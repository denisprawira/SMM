import { Inject, Injectable } from '@nestjs/common'
import { roleAtLeast, type ConnectionStatus, type Platform } from '@smm/shared'
import {
  commentsSupported,
  parsePostKey,
  postKey,
  type CommentReply,
  type CommentsAccess,
  type CommentsPage,
  type CommentsQuery,
  type EngagementAccount,
  type EngagementComment,
  type EngagementOverview,
  type EngagementPost,
  type EngagementPostsQuery,
  type EngagementRefreshBody,
  type EngagementRefreshResult,
} from '@smm/shared/engagement'
import { AppError, forbidden, notFound, unprocessable } from '../../common/app-errors.js'
import { canAccessAccount, type RequestContext } from '../../common/request-context.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { isProviderError } from '../../providers/provider-errors.js'
import { COMMENTS_PROVIDERS, type CommentsProvider } from '../../providers/provider.types.js'
import { InsightsSyncService } from '../analytics/insights-sync.service.js'
import { COMMENT_ACCOUNT_SELECT, CommentsSyncService, RECONNECT_FOR_COMMENTS } from './comments-sync.service.js'

const DEFAULT_PAGE = 20
/** Posts listed by the monitor (newest first, before filters). */
const MAX_POSTS = 500

type StatRow = { contentId: string; accountId: string; stored: number; unanswered: number; last: Date | null }

const ACCESS_NOTE: Record<Exclude<CommentsAccess, 'ok'>, string> = {
  unsupported: 'TikTok doesn’t share comment text with apps. Views, likes and comment counts still update.',
  needs_reconnect: RECONNECT_FOR_COMMENTS,
  error: 'Relay couldn’t load new comments last time. It will try again automatically.',
}

/** Link to a platform post Relay didn't publish (Instagram permalinks need an extra API field, so none). */
function platformUrl(platform: Platform, externalPostId: string | null, handle: string): string | null {
  if (!externalPostId || externalPostId.startsWith('sbx_')) return null
  if (platform === 'youtube') return `https://www.youtube.com/watch?v=${encodeURIComponent(externalPostId)}`
  if (platform === 'facebook') return `https://www.facebook.com/${encodeURIComponent(externalPostId)}`
  if (platform === 'tiktok' && handle.startsWith('@')) return `https://www.tiktok.com/${handle}/video/${encodeURIComponent(externalPostId)}`
  return null
}

const encodeCursor = (at: Date, id: string) => Buffer.from(`${at.toISOString()}|${id}`).toString('base64url')
function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|')
  const at = new Date(iso ?? '')
  return id && Number.isFinite(at.getTime()) ? { at, id } : null
}

/**
 * Engagement page (comments monitor): platform posts with their views and comment counts per account, the comment
 * threads Relay has synced, replies sent as the account, and an on-demand comments refresh. Every read is limited to
 * the accounts the caller may access (Settings › Team); replying and refreshing need editor or above.
 */
@Injectable()
export class EngagementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly sync: CommentsSyncService,
    private readonly insights: InsightsSyncService,
    @Inject(COMMENTS_PROVIDERS) private readonly providers: Record<Platform, CommentsProvider>,
  ) {}

  private async visibleAccounts(ctx: RequestContext) {
    const accounts = await this.prisma.socialAccount.findMany({
      where: { workspaceId: ctx.workspaceId, deletedAt: null, status: { not: 'connecting' } },
      orderBy: { position: 'asc' },
      select: { id: true, platform: true, name: true, handle: true, initials: true, status: true, commentSyncState: { select: { status: true, message: true, lastSyncAt: true } } },
    })
    return accounts.filter((a) => canAccessAccount(ctx, a.id))
  }

  private access(a: { platform: Platform; status: ConnectionStatus; commentSyncState: { status: string; message: string | null } | null }): { access: CommentsAccess; note: string | null } {
    if (!commentsSupported(a.platform)) return { access: 'unsupported', note: ACCESS_NOTE.unsupported }
    if (a.status !== 'connected') return { access: 'needs_reconnect', note: 'Reconnect this account to load new comments.' }
    const s = a.commentSyncState?.status
    if (s === 'needs_reconnect') return { access: 'needs_reconnect', note: a.commentSyncState?.message ?? ACCESS_NOTE.needs_reconnect }
    if (s === 'error') return { access: 'error', note: ACCESS_NOTE.error }
    return { access: 'ok', note: null }
  }

  /** GET /api/engagement/posts */
  async overview(ctx: RequestContext, q: EngagementPostsQuery): Promise<EngagementOverview> {
    const accounts = await this.visibleAccounts(ctx)
    const byId = new Map(accounts.map((a) => [a.id, a]))
    const ids = accounts.map((a) => a.id)

    const [contents, stats] = await Promise.all([
      this.prisma.contentInsight.findMany({
        where: { workspaceId: ctx.workspaceId, removedAt: null, targets: { some: { accountId: { in: ids } } } },
        orderBy: [{ publishedOn: 'desc' }, { id: 'asc' }],
        take: MAX_POSTS,
        include: {
          targets: { select: { accountId: true, weight: true } },
          post: { select: { targets: { select: { accountId: true, externalUrl: true } } } },
        },
      }),
      ids.length
        ? this.prisma.$queryRaw<StatRow[]>`
            SELECT c."contentId", c."accountId",
              count(*)::int AS stored,
              (count(*) FILTER (WHERE NOT c."authorIsOwner" AND NOT EXISTS (
                SELECT 1 FROM post_comments r WHERE r."parentId" = c.id AND r."authorIsOwner")))::int AS unanswered,
              max(c."publishedAt") AS last
            FROM post_comments c
            WHERE c."workspaceId" = ${ctx.workspaceId} AND c."parentId" IS NULL
            GROUP BY c."contentId", c."accountId"`
        : Promise.resolve([] as StatRow[]),
    ])
    const statOf = new Map(stats.map((s) => [postKey(s.contentId, s.accountId), s]))

    const all: EngagementPost[] = []
    for (const c of contents) {
      for (const t of c.targets) {
        const account = byId.get(t.accountId)
        if (!account) continue
        const key = postKey(c.id, account.id)
        const stat = statOf.get(key)
        const relayUrl = c.post?.targets.find((pt) => pt.accountId === account.id && pt.externalUrl)?.externalUrl ?? null
        all.push({
          key,
          contentId: c.id,
          accountId: account.id,
          platform: account.platform,
          title: c.title,
          tone: c.tone,
          publishedOn: c.publishedOn.toISOString().slice(0, 10),
          externalUrl: relayUrl ?? platformUrl(account.platform, c.externalPostId, account.handle),
          thumbnailUrl: c.thumbnailUrl,
          views: Math.round(c.views * t.weight),
          likes: Math.round(c.likes * t.weight),
          comments: Math.max(Math.round(c.comments * t.weight), stat?.stored ?? 0),
          shares: c.shares === null ? null : Math.round(c.shares * t.weight),
          engRate: c.engRate,
          commentsSupported: commentsSupported(account.platform),
          storedComments: stat?.stored ?? 0,
          unanswered: stat?.unanswered ?? 0,
          lastCommentAt: stat?.last ? new Date(stat.last).toISOString() : null,
        })
      }
    }

    const accountRows: EngagementAccount[] = accounts.map((a) => {
      const mine = all.filter((p) => p.accountId === a.id)
      const { access, note } = this.access(a)
      return {
        id: a.id,
        platform: a.platform,
        name: a.name,
        handle: a.handle,
        initials: a.initials,
        status: a.status,
        commentsAccess: access,
        commentsNote: note,
        posts: mine.length,
        unanswered: mine.reduce((n, p) => n + p.unanswered, 0),
      }
    })

    const account = q.account && q.account !== 'all' && byId.has(q.account) ? q.account : null
    const needle = q.q?.toLowerCase()
    const posts = all.filter((p) => (!account || p.accountId === account) && (!needle || p.title.toLowerCase().includes(needle)))
    const sort = q.sort ?? 'recent'
    const recent = (a: EngagementPost, b: EngagementPost) => (a.publishedOn < b.publishedOn ? 1 : a.publishedOn > b.publishedOn ? -1 : a.key.localeCompare(b.key))
    posts.sort((a, b) => {
      if (sort === 'views') return b.views - a.views || recent(a, b)
      if (sort === 'comments') return b.comments - a.comments || recent(a, b)
      if (sort === 'unanswered') return b.unanswered - a.unanswered || (b.lastCommentAt ?? '').localeCompare(a.lastCommentAt ?? '') || recent(a, b)
      return recent(a, b)
    })

    const synced = accounts
      .filter((a) => !account || a.id === account)
      .map((a) => a.commentSyncState?.lastSyncAt)
      .filter((d): d is Date => !!d)
    return {
      accounts: accountRows,
      posts,
      totals: {
        posts: posts.length,
        views: posts.reduce((n, p) => n + p.views, 0),
        likes: posts.reduce((n, p) => n + p.likes, 0),
        comments: posts.reduce((n, p) => n + p.comments, 0),
        unanswered: posts.reduce((n, p) => n + p.unanswered, 0),
      },
      syncedAt: synced.length ? new Date(Math.max(...synced.map((d) => d.getTime()))).toISOString() : null,
      canReply: roleAtLeast(ctx.role, 'editor'),
    }
  }

  /** GET /api/engagement/comments — newest first, keyset-paginated, replies oldest first. */
  async comments(ctx: RequestContext, q: CommentsQuery): Promise<CommentsPage> {
    const visible = new Set((await this.visibleAccounts(ctx)).map((a) => a.id))
    const post = q.post ? parsePostKey(q.post) : null
    let accountIds = [...visible]
    if (q.account && q.account !== 'all') accountIds = accountIds.filter((id) => id === q.account)
    if (post) accountIds = accountIds.filter((id) => id === post.accountId)
    if (!accountIds.length) return { comments: [], nextCursor: null }

    const limit = q.limit ?? DEFAULT_PAGE
    const cursor = q.cursor ? decodeCursor(q.cursor) : null
    const rows = await this.prisma.postComment.findMany({
      where: {
        workspaceId: ctx.workspaceId,
        parentId: null,
        accountId: { in: accountIds },
        content: { removedAt: null },
        ...(post ? { contentId: post.contentId } : {}),
        ...(q.filter === 'unanswered' ? { authorIsOwner: false, replies: { none: { authorIsOwner: true } } } : {}),
        ...(q.q ? { OR: [{ text: { contains: q.q, mode: 'insensitive' as const } }, { authorName: { contains: q.q, mode: 'insensitive' as const } }, { authorHandle: { contains: q.q, mode: 'insensitive' as const } }] } : {}),
        ...(cursor ? { AND: [{ OR: [{ publishedAt: { lt: cursor.at } }, { publishedAt: cursor.at, id: { lt: cursor.id } }] }] } : {}),
      },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: {
        content: { select: { title: true } },
        sentBy: { select: { name: true } },
        replies: { orderBy: [{ publishedAt: 'asc' }, { id: 'asc' }], include: { sentBy: { select: { name: true } } } },
      },
    })
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return {
      comments: page.map(
        (c): EngagementComment => ({
          ...this.replyDto(c),
          postKey: postKey(c.contentId, c.accountId),
          postTitle: c.content.title,
          platform: c.platform,
          accountId: c.accountId,
          replyCount: Math.max(c.replyCount, c.replies.length),
          answered: c.authorIsOwner || c.replies.some((r) => r.authorIsOwner),
          replies: c.replies.map((r) => this.replyDto(r)),
        }),
      ),
      nextCursor: rows.length > limit && last ? encodeCursor(last.publishedAt, last.id) : null,
    }
  }

  private replyDto(c: { id: string; authorName: string; authorHandle: string | null; authorAvatarUrl: string | null; authorIsOwner: boolean; text: string; likeCount: number; publishedAt: Date; sentBy: { name: string } | null }): CommentReply {
    return {
      id: c.id,
      author: { name: c.authorName, handle: c.authorHandle, avatarUrl: c.authorAvatarUrl, isOwner: c.authorIsOwner },
      text: c.text,
      likeCount: c.likeCount,
      publishedAt: c.publishedAt.toISOString(),
      sentBy: c.sentBy?.name ?? null,
    }
  }

  /** POST /api/engagement/comments/:id/reply — replies under the thread's top-level comment, as the account. */
  async reply(ctx: RequestContext, commentId: string, text: string): Promise<CommentReply> {
    const comment = await this.prisma.postComment.findFirst({
      where: { id: commentId, workspaceId: ctx.workspaceId },
      select: { id: true, parentId: true, externalId: true, accountId: true, contentId: true, platform: true, parent: { select: { id: true, externalId: true } } },
    })
    if (!comment) throw notFound('That comment no longer exists.')
    if (!canAccessAccount(ctx, comment.accountId)) throw forbidden('You don’t have access to this account.')
    if (!commentsSupported(comment.platform)) throw unprocessable('TikTok doesn’t let apps reply to comments.')
    const top = comment.parent ?? { id: comment.id, externalId: comment.externalId }

    const [account, content] = await Promise.all([
      this.prisma.socialAccount.findFirst({ where: { id: comment.accountId, deletedAt: null }, select: { ...COMMENT_ACCOUNT_SELECT, status: true } }),
      this.prisma.contentInsight.findUnique({ where: { id: comment.contentId }, select: { externalPostId: true, removedAt: true } }),
    ])
    if (!account) throw notFound('This account was removed.')
    if (content?.removedAt) throw notFound('This post was deleted on the platform.')
    if (account.status !== 'connected') throw unprocessable(`Reconnect ${account.name} before replying.`)
    if (this.sync.missingScopes(account, 'reply').length) {
      await this.sync.writeState(account, 'needs_reconnect', 'Reconnect this account to let Relay reply to comments.')
      throw unprocessable(`Reconnect ${account.name} to let Relay reply to comments.`)
    }

    let reply
    try {
      reply = await this.providers[account.platform].reply(this.sync.creds(account), { externalPostId: content?.externalPostId ?? '', parentExternalId: top.externalId, text, owner: this.sync.owner(account) })
    } catch (e) {
      if (isProviderError(e) && (e.code === 'ERR_REAUTH_REQUIRED' || e.code === 'ERR_TOKEN_EXPIRED')) {
        await this.sync.writeState(account, 'needs_reconnect', 'Reconnect this account to let Relay reply to comments.')
        throw unprocessable(`Reconnect ${account.name} to let Relay reply to comments.`)
      }
      if (isProviderError(e) && e.code === 'ERR_RATE_LIMITED') throw AppError.of('RATE_LIMITED', 'The platform is limiting requests right now. Try again in a minute.')
      if (isProviderError(e) && e.code === 'ERR_PROVIDER_UNAVAILABLE') throw AppError.of('PROVIDER_UNAVAILABLE', 'The platform didn’t respond. Try again in a minute.')
      throw unprocessable(`The platform rejected the reply: ${e instanceof Error ? e.message.slice(0, 200) : 'unknown error'}`)
    }

    const saved = await this.sync.upsert(account, comment.contentId, reply, top.id, 0, ctx.userId)
    await this.prisma.postComment.update({ where: { id: top.id }, data: { replyCount: { increment: 1 } } })
    const row = await this.prisma.postComment.findUniqueOrThrow({ where: { id: saved.id }, include: { sentBy: { select: { name: true } } } })
    return this.replyDto(row)
  }

  /**
   * POST /api/engagement/refresh — one post, one account, or every account in scope: first the views and counts
   * (the analytics insights sync of the platforms involved), then the comment threads.
   */
  async refresh(ctx: RequestContext, body: EngagementRefreshBody): Promise<EngagementRefreshResult> {
    const visible = await this.visibleAccounts(ctx)
    const post = body.post ? parsePostKey(body.post) : null
    let scope = visible
    if (post) scope = scope.filter((a) => a.id === post.accountId)
    else if (body.account && body.account !== 'all') scope = scope.filter((a) => a.id === body.account)
    const failed: EngagementRefreshResult['failed'] = []
    const connected = scope.filter((a) => a.status === 'connected')
    for (const platform of new Set(connected.map((a) => a.platform))) {
      const outcome = await this.insights.syncPlatform(ctx.workspaceId, platform)
      // Only connected accounts are synced, so only they can have failed.
      if (!outcome.ok) for (const a of connected.filter((s) => s.platform === platform)) failed.push({ accountId: a.id, message: `Views and counts: ${outcome.message.slice(0, 200)}` })
    }
    if (scope.length) failed.push(...(await this.sync.sync(ctx.workspaceId, { accountIds: scope.map((a) => a.id), contentId: post?.contentId })).failed)
    return { syncedAt: this.clock.now().toISOString(), failed }
  }
}
