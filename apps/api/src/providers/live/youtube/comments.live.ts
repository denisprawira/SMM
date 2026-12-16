import { count } from '../../../modules/analytics/insights-batch.js'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, CommentOwner, CommentsProvider, ProviderComment, ProviderDeps, ProviderReply } from '../../provider.types.js'
import { httpJson } from '../http.js'

const DATA_API = 'https://www.googleapis.com/youtube/v3'
/** Upper bound on comment-thread pages read per video and sync (100 per page). */
const MAX_PAGES = 3

type YtSnippet = {
  authorDisplayName?: string
  authorProfileImageUrl?: string
  authorChannelUrl?: string
  authorChannelId?: { value?: string }
  textOriginal?: string
  textDisplay?: string
  likeCount?: number
  publishedAt?: string
}
type YtComment = { id: string; snippet?: YtSnippet }
type YtThread = { id: string; snippet?: { topLevelComment?: YtComment; totalReplyCount?: number }; replies?: { comments?: YtComment[] } }
type Threads = { items?: YtThread[]; nextPageToken?: string }

/** `@handle` from a channel URL (`http://www.youtube.com/@handle`) or a display name that is one. */
function handleOf(s: YtSnippet): string | null {
  const fromUrl = /\/(@[^/?#]+)/.exec(s.authorChannelUrl ?? '')?.[1]
  if (fromUrl) return decodeURIComponent(fromUrl)
  return s.authorDisplayName?.startsWith('@') ? s.authorDisplayName : null
}

export function ytReply(c: YtComment, owner: CommentOwner): ProviderReply {
  const s = c.snippet ?? {}
  return {
    externalId: c.id,
    authorName: s.authorDisplayName || 'YouTube user',
    authorHandle: handleOf(s),
    authorAvatarUrl: s.authorProfileImageUrl ?? null,
    authorIsOwner: !!owner.externalId && s.authorChannelId?.value === owner.externalId,
    text: s.textOriginal ?? s.textDisplay ?? '',
    likeCount: count(s.likeCount),
    publishedAt: new Date(s.publishedAt ?? 0),
  }
}

/** A 403 whose reason is a missing scope means the channel must be reconnected; `commentsDisabled` means no comments. */
function ytError(e: unknown): never {
  if (e instanceof ProviderError && e.providerStatus === 403 && /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|forbidden/i.test(e.message)) {
    throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 403, 'YouTube needs the channel to be reconnected to read comments')
  }
  throw e
}

/**
 * Live YouTube comments (Engagement page): `commentThreads.list` (newest first, with up to 5 replies inline) and
 * `comments.insert` to reply (`youtube.force-ssl`, already part of Relay's YouTube consent).
 */
export class YouTubeCommentsProvider implements CommentsProvider {
  readonly supported = true

  constructor(protected readonly deps: ProviderDeps) {}

  async list(account: AccountCreds, externalPostId: string, opts: { limit: number; owner: CommentOwner }): Promise<ProviderComment[] | null> {
    const auth = { headers: { Authorization: `Bearer ${await account.accessToken()}` }, retries: 1 }
    const out: ProviderComment[] = []
    let pageToken: string | undefined
    for (let page = 0; page < MAX_PAGES && out.length < opts.limit; page++) {
      const q = new URLSearchParams({ part: 'snippet,replies', videoId: externalPostId, order: 'time', maxResults: String(Math.min(100, opts.limit)), textFormat: 'plainText', ...(pageToken ? { pageToken } : {}) })
      let res: Threads
      try {
        res = await httpJson<Threads>(`${DATA_API}/commentThreads?${q}`, auth)
      } catch (e) {
        if (e instanceof ProviderError && e.providerStatus === 403 && /commentsDisabled/i.test(e.message)) return []
        // `videoNotFound`: the video was deleted.
        if (e instanceof ProviderError && e.providerStatus === 404) return null
        ytError(e)
      }
      for (const t of res.items ?? []) {
        const top = t.snippet?.topLevelComment
        if (!top) continue
        const replies = (t.replies?.comments ?? []).map((r) => ytReply(r, opts.owner)).sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime())
        out.push({ ...ytReply(top, opts.owner), replyCount: count(t.snippet?.totalReplyCount), replies })
      }
      pageToken = res.nextPageToken
      if (!pageToken) break
    }
    return out.slice(0, opts.limit)
  }

  async reply(account: AccountCreds, a: { externalPostId: string; parentExternalId: string; text: string; owner: CommentOwner }): Promise<ProviderReply> {
    const res = await httpJson<YtComment>(`${DATA_API}/comments?part=snippet`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await account.accessToken()}` },
      json: { snippet: { parentId: a.parentExternalId, textOriginal: a.text } },
    }).catch(ytError)
    const reply = ytReply(res, a.owner)
    return { ...reply, authorIsOwner: true, text: reply.text || a.text, publishedAt: res.snippet?.publishedAt ? reply.publishedAt : this.deps.clock.now() }
  }
}
