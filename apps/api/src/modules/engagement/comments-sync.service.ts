import { Inject, Injectable, Logger } from '@nestjs/common'
import { addDaysIso, type Platform } from '@smm/shared'
import { commentsSupported } from '@smm/shared/engagement'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { isProviderError } from '../../providers/provider-errors.js'
import { COMMENTS_PROVIDERS, type AccountCreds, type CommentOwner, type CommentsProvider, type ProviderComment, type ProviderReply } from '../../providers/provider.types.js'
import { SandboxScenarioService } from '../../providers/sandbox/scenario.js'
import { TokenService } from '../../providers/token.service.js'

/** Posts published in the last 30 days are watched for new comments. */
export const COMMENTS_WATCH_DAYS = 30
/** Newest posts per account read per sync, and newest top-level comments per post. */
const POSTS_PER_SYNC = 25
const COMMENTS_PER_POST = 100

export type CommentAccount = { id: string; workspaceId: string; platform: Platform; externalId: string | null; name: string; handle: string; providerMeta: unknown; scopes: string[] }
export const COMMENT_ACCOUNT_SELECT = { id: true, workspaceId: true, platform: true, externalId: true, name: true, handle: true, providerMeta: true, scopes: true } as const

export const RECONNECT_FOR_COMMENTS = 'Reconnect this account to let Relay read its comments.'

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/**
 * Pulls comment threads of recent platform posts into `post_comments` (Engagement page) and records each account's
 * comments access in `comment_sync_states`. Never deletes rows: a platform that stops returning a comment keeps it.
 * A post the platform reports deleted gets `removedAt` (hidden; the insights sync brings it back if it is listed again).
 * TikTok is skipped (no comment text in its Display API). A missing permission (`ERR_REAUTH_REQUIRED`) marks the
 * account `needs_reconnect` without touching its connection status, so publishing keeps working.
 */
@Injectable()
export class CommentsSyncService {
  private readonly logger = new Logger(CommentsSyncService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly tokens: TokenService,
    @Inject(COMMENTS_PROVIDERS) private readonly providers: Record<Platform, CommentsProvider>,
  ) {}

  creds(a: CommentAccount): AccountCreds {
    return {
      id: a.id,
      workspaceId: a.workspaceId,
      platform: a.platform,
      externalId: a.externalId,
      name: a.name,
      accessToken: () => this.tokens.getAccessToken(a.id),
      meta: asObject(a.providerMeta),
      sandbox: SandboxScenarioService.accountFlags(a.providerMeta),
    }
  }

  owner(a: CommentAccount): CommentOwner {
    return { externalId: a.externalId, handle: a.handle }
  }

  /** Scopes the account was granted before Relay asked for the comment permissions (an empty grant is unknown: allowed). */
  missingScopes(a: CommentAccount, need: 'read' | 'reply'): string[] {
    const required = this.providers[a.platform].scopes?.[need] ?? []
    return a.scopes.length ? required.filter((s) => !a.scopes.includes(s)) : []
  }

  /** Connected accounts among `accountIds` (every one when omitted); only one post with `contentId`. */
  async sync(workspaceId: string, opts: { accountIds?: string[]; contentId?: string } = {}): Promise<{ failed: { accountId: string; message: string }[] }> {
    const accounts: CommentAccount[] = await this.prisma.socialAccount.findMany({
      where: { workspaceId, status: 'connected', deletedAt: null, ...(opts.accountIds ? { id: { in: opts.accountIds } } : {}) },
      orderBy: { position: 'asc' },
      select: COMMENT_ACCOUNT_SELECT,
    })
    const failed: { accountId: string; message: string }[] = []
    for (const account of accounts) {
      if (!commentsSupported(account.platform) || !this.providers[account.platform].supported) continue
      const error = await this.syncAccount(account, opts.contentId)
      if (error) failed.push({ accountId: account.id, message: error })
    }
    return { failed }
  }

  /** Scheduled job: every workspace with a connected Instagram, Facebook or YouTube account. */
  async syncAll(): Promise<void> {
    const workspaces = await this.prisma.workspace.findMany({
      where: { accounts: { some: { status: 'connected', deletedAt: null, platform: { in: ['instagram', 'facebook', 'youtube'] } } } },
      select: { id: true },
    })
    for (const ws of workspaces) {
      try {
        await this.sync(ws.id)
      } catch (e) {
        this.logger.error(`Comments sync of workspace ${ws.id} failed: ${(e as Error).message}`)
      }
    }
  }

  /** Returns the failure message, or null on success. */
  private async syncAccount(account: CommentAccount, contentId?: string): Promise<string | null> {
    const since = addDaysIso(this.clock.today('UTC'), -COMMENTS_WATCH_DAYS)
    const posts = await this.prisma.contentInsight.findMany({
      where: {
        workspaceId: account.workspaceId,
        platform: account.platform,
        externalPostId: { not: null },
        removedAt: null,
        targets: { some: { accountId: account.id } },
        ...(contentId ? { id: contentId } : { publishedOn: { gte: new Date(`${since}T00:00:00.000Z`) } }),
      },
      orderBy: { publishedOn: 'desc' },
      take: POSTS_PER_SYNC,
      select: { id: true, externalPostId: true },
    })
    const provider = this.providers[account.platform]
    if (this.missingScopes(account, 'read').length) {
      await this.writeState(account, 'needs_reconnect', RECONNECT_FOR_COMMENTS)
      return RECONNECT_FOR_COMMENTS
    }
    try {
      for (const post of posts) {
        const comments = await provider.list(this.creds(account), post.externalPostId!, { limit: COMMENTS_PER_POST, owner: this.owner(account) })
        if (comments) await this.store(account, post.id, comments)
        else await this.prisma.contentInsight.update({ where: { id: post.id }, data: { removedAt: this.clock.now() } })
      }
      await this.writeState(account, 'ok', null)
      return null
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      const reconnect = isProviderError(e) && (e.code === 'ERR_REAUTH_REQUIRED' || e.code === 'ERR_TOKEN_EXPIRED')
      this.logger.warn(`Comments sync failed for ${account.id} (${account.platform}): ${message}`)
      const note = reconnect ? RECONNECT_FOR_COMMENTS : message.slice(0, 300)
      await this.writeState(account, reconnect ? 'needs_reconnect' : 'error', note)
      return note
    }
  }

  async writeState(account: { id: string; workspaceId: string }, status: 'ok' | 'needs_reconnect' | 'error', message: string | null) {
    const now = this.clock.now()
    await this.prisma.commentSyncState.upsert({
      where: { accountId: account.id },
      create: { accountId: account.id, workspaceId: account.workspaceId, status, message, lastSyncAt: status === 'ok' ? now : null },
      update: { status, message, ...(status === 'ok' ? { lastSyncAt: now } : {}) },
    })
  }

  /** Upsert a post's threads (top-level comments, then their replies). */
  private async store(account: CommentAccount, contentId: string, comments: ProviderComment[]) {
    for (const c of comments) {
      const top = await this.upsert(account, contentId, c, null, c.replyCount)
      for (const r of c.replies) await this.upsert(account, contentId, r, top.id, 0)
    }
  }

  async upsert(account: { id: string; workspaceId: string; platform: Platform }, contentId: string, c: ProviderReply, parentId: string | null, replyCount: number, sentById?: string) {
    const values = {
      authorName: c.authorName.slice(0, 200),
      authorHandle: c.authorHandle?.slice(0, 200) ?? null,
      authorAvatarUrl: c.authorAvatarUrl?.slice(0, 1000) ?? null,
      authorIsOwner: c.authorIsOwner,
      text: c.text.slice(0, 10_000),
      likeCount: c.likeCount,
      replyCount,
      publishedAt: c.publishedAt,
    }
    return this.prisma.postComment.upsert({
      where: { workspaceId_platform_externalId: { workspaceId: account.workspaceId, platform: account.platform, externalId: c.externalId } },
      create: { workspaceId: account.workspaceId, accountId: account.id, contentId, platform: account.platform, externalId: c.externalId, parentId, sentById: sentById ?? null, ...values },
      update: values,
      select: { id: true },
    })
  }
}
