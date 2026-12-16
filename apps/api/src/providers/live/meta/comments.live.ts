import type { Platform } from '@smm/shared'
import { count } from '../../../modules/analytics/insights-batch.js'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, CommentOwner, CommentsProvider, ProviderComment, ProviderDeps, ProviderReply } from '../../provider.types.js'
import { httpJson } from '../http.js'
import { isGraphObjectMissing, metaError } from './insights.live.js'

/** Upper bound on comment pages read per post and sync (50 per page). */
const MAX_PAGES = 4

type IgComment = { id: string; text?: string; timestamp?: string; username?: string; like_count?: number; from?: { id?: string; username?: string }; replies?: { data?: IgComment[] } }
type FbComment = { id: string; message?: string; created_time?: string; from?: { id?: string; name?: string }; like_count?: number; comment_count?: number; comments?: { data?: FbComment[] } }
type Paged<T> = { data?: T[]; paging?: { next?: string } }

const IG_FIELDS = 'id,text,timestamp,username,like_count,from{id,username}'
const FB_FIELDS = 'id,message,created_time,from,like_count'

const bareHandle = (h: string) => h.replace(/^@/, '').toLowerCase()
const newestFirst = <T extends { publishedAt: Date }>(a: T, b: T) => b.publishedAt.getTime() - a.publishedAt.getTime()

/** Instagram comment → reply shape. The Graph API returns no commenter pictures. */
export function igReply(c: IgComment, owner: CommentOwner): ProviderReply {
  const username = c.from?.username ?? c.username ?? null
  const byId = !!owner.externalId && c.from?.id === owner.externalId
  const byHandle = !!username && !!owner.handle && bareHandle(username) === bareHandle(owner.handle)
  return {
    externalId: c.id,
    authorName: username ?? 'Instagram user',
    authorHandle: username ? `@${username}` : null,
    authorAvatarUrl: null,
    authorIsOwner: byId || byHandle,
    text: c.text ?? '',
    likeCount: count(c.like_count),
    publishedAt: new Date(c.timestamp ?? 0),
  }
}

/** Facebook comment → reply shape (`from` is only returned for people who allow it; the page itself always). */
export function fbReply(c: FbComment, owner: CommentOwner): ProviderReply {
  return {
    externalId: c.id,
    authorName: c.from?.name ?? 'Facebook user',
    authorHandle: null,
    authorAvatarUrl: null,
    authorIsOwner: !!owner.externalId && c.from?.id === owner.externalId,
    text: c.message ?? '',
    likeCount: count(c.like_count),
    publishedAt: new Date(c.created_time ?? 0),
  }
}

/**
 * Live Instagram / Facebook comments (Engagement page):
 * - Instagram: `GET /{media-id}/comments` (+ `replies`), reply with `POST /{comment-id}/replies` — `instagram_manage_comments`.
 * - Facebook: `GET /{post-id}/comments?filter=toplevel` (+ nested `comments`), reply with `POST /{comment-id}/comments` —
 *   `pages_read_user_content` to read, `pages_manage_engagement` to reply.
 * A missing permission is Graph error 10/200–299, which `metaError` turns into `ERR_REAUTH_REQUIRED`; a deleted post is
 * Graph 100/33 (`null`).
 */
export class MetaCommentsProvider implements CommentsProvider {
  readonly supported = true
  readonly scopes: { read: string[]; reply: string[] }

  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {
    this.scopes = platform === 'instagram' ? { read: ['instagram_manage_comments'], reply: ['instagram_manage_comments'] } : { read: ['pages_read_user_content'], reply: ['pages_manage_engagement'] }
  }

  private get base() {
    return `https://graph.facebook.com/${this.deps.cfg.env.META_GRAPH_VERSION}`
  }

  async list(account: AccountCreds, externalPostId: string, opts: { limit: number; owner: CommentOwner }): Promise<ProviderComment[] | null> {
    try {
      return await this.read(account, externalPostId, opts)
    } catch (e) {
      if (isGraphObjectMissing(e)) return null
      throw e
    }
  }

  private async read(account: AccountCreds, externalPostId: string, opts: { limit: number; owner: CommentOwner }): Promise<ProviderComment[]> {
    const token = await account.accessToken()
    if (this.platform === 'instagram') {
      const fields = `${IG_FIELDS},replies{${IG_FIELDS}}`
      const rows = await this.paged<IgComment>(`${this.base}/${externalPostId}/comments?${new URLSearchParams({ fields, limit: '50', access_token: token })}`, opts.limit)
      return rows
        .map((c) => {
          const replies = (c.replies?.data ?? []).map((r) => igReply(r, opts.owner)).sort((a, b) => -newestFirst(a, b))
          return { ...igReply(c, opts.owner), replyCount: replies.length, replies }
        })
        .sort(newestFirst)
        .slice(0, opts.limit)
    }
    const fields = `${FB_FIELDS},comment_count,comments.limit(25){${FB_FIELDS}}`
    const query = new URLSearchParams({ fields, filter: 'toplevel', order: 'reverse_chronological', limit: '50', access_token: token })
    const rows = await this.paged<FbComment>(`${this.base}/${externalPostId}/comments?${query}`, opts.limit)
    return rows
      .map((c) => {
        const replies = (c.comments?.data ?? []).map((r) => fbReply(r, opts.owner)).sort((a, b) => -newestFirst(a, b))
        return { ...fbReply(c, opts.owner), replyCount: Math.max(count(c.comment_count), replies.length), replies }
      })
      .sort(newestFirst)
      .slice(0, opts.limit)
  }

  async reply(account: AccountCreds, a: { externalPostId: string; parentExternalId: string; text: string; owner: CommentOwner }): Promise<ProviderReply> {
    const token = await account.accessToken()
    const edge = this.platform === 'instagram' ? 'replies' : 'comments'
    const res = await httpJson<{ id?: string }>(`${this.base}/${a.parentExternalId}/${edge}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ message: a.text, access_token: token }),
    }).catch(metaError)
    if (!res.id) throw new ProviderError('ERR_PLATFORM_REJECTED', false, {}, 502, 'Meta did not return the reply id')
    return {
      externalId: res.id,
      authorName: this.platform === 'instagram' ? bareHandle(a.owner.handle) || account.name : account.name,
      authorHandle: this.platform === 'instagram' && a.owner.handle ? a.owner.handle : null,
      authorAvatarUrl: null,
      authorIsOwner: true,
      text: a.text,
      likeCount: 0,
      publishedAt: this.deps.clock.now(),
    }
  }

  /** Pages of comments until `limit` rows or the page cap. */
  private async paged<T>(url: string, limit: number): Promise<T[]> {
    const items: T[] = []
    let next: string | undefined = url
    for (let page = 0; next && page < MAX_PAGES && items.length < limit; page++) {
      const res: Paged<T> = await httpJson<Paged<T>>(next, { retries: 1 }).catch(metaError)
      items.push(...(res.data ?? []))
      next = res.paging?.next
    }
    return items
  }
}
