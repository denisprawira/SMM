import type { Platform } from '@smm/shared'
import { contentLookbackStart, count, dailyFromPosts, keptPosts, listingCoveredFrom, utcDay, type InsightsPostRow, type RichInsightsBatch } from '../../../modules/analytics/insights-batch.js'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, InsightsProvider, ProviderDeps } from '../../provider.types.js'
import { httpJson } from '../http.js'

/** Upper bound on pages of media/posts read per sync (50 per page). */
const MAX_PAGES = 10

type Paged<T> = { data?: T[]; paging?: { next?: string } }
type InsightValue = { name: string; values?: { value?: unknown }[]; total_value?: { value?: unknown } }
type IgMedia = { id: string; caption?: string; timestamp?: string; like_count?: number; comments_count?: number; media_type?: string; media_url?: string; thumbnail_url?: string }
type FbPost = {
  id: string
  message?: string
  created_time?: string
  full_picture?: string
  shares?: { count?: number }
  reactions?: { summary?: { total_count?: number } }
  comments?: { summary?: { total_count?: number } }
}

/** What one account's listing read: the posts kept (with insights), and every post it returned. */
type Listing = { posts: InsightsPostRow[]; listed: { id: string; publishedOn: string }[]; ended: boolean }

/** Listed items with a timestamp, with their id and publish day (UTC). */
function dated<T extends { id: string }>(items: T[], at: (item: T) => string | undefined): { item: T; id: string; publishedOn: string }[] {
  return items.flatMap((item) => {
    const ts = at(item)
    return ts ? [{ item, id: item.id, publishedOn: utcDay(ts) }] : []
  })
}

/** Graph error code from a ProviderError message (`{"error":{"code":190,…}}`). */
const graphCode = (e: ProviderError) => Number(/"code"\s*:\s*(\d+)/.exec(e.message)?.[1] ?? Number.NaN)

/** Graph 100/33 ("Object with ID … does not exist"): the post or media was deleted. */
export const isGraphObjectMissing = (e: unknown) => e instanceof ProviderError && e.code === 'ERR_PLATFORM_REJECTED' && graphCode(e) === 100 && /"error_subcode"\s*:\s*33\b/.test(e.message)

/**
 * Graph errors arrive as HTTP 400 with `error.code`: an invalid or expired token (190, 102) or a revoked permission
 * (10, 200–299) needs the user to log in again; rate limits (4, 17, 32, 613) are retryable.
 */
export function metaError(e: unknown): never {
  if (e instanceof ProviderError && e.code === 'ERR_PLATFORM_REJECTED') {
    const code = graphCode(e)
    if (code === 190 || code === 102 || code === 10 || (code >= 200 && code < 300)) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, e.providerStatus ?? 400, 'Meta needs the user to log in again')
    if (code === 4 || code === 17 || code === 32 || code === 613) throw new ProviderError('ERR_RATE_LIMITED', true, {}, 429, e.message)
  }
  throw e
}

/** `{ metric: value }` from an insights response (lifetime `values[0]` or `total_value`). */
export function insightValues(rows: InsightValue[] | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  for (const r of rows ?? []) out[r.name] = count(r.total_value?.value ?? r.values?.[0]?.value)
  return out
}

const firstLine = (s: string | undefined) => s?.split('\n')[0]?.trim().slice(0, 120) || undefined

/**
 * Live Instagram / Facebook insights (DESIGN §6.4), lifetime counts per post:
 * - Instagram: `GET /{ig-user-id}/media` (likes, comments) + `GET /{media-id}/insights?metric=views,reach,saved,shares`.
 * - Facebook: `GET /{page-id}/published_posts` (reactions, comments, shares) + `GET /{post-id}/insights` views/viewers.
 * Neither API offers an account-level daily views series any more, so the daily rows attribute each post's counts to
 * the day it was published (`dailyFromPosts`). An insights metric a Graph version does not know (error 100) falls
 * back to the older metric names, then to no value, so one renamed metric never fails the whole sync.
 */
export class MetaInsightsProvider implements InsightsProvider {
  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {}

  private get base() {
    return `https://graph.facebook.com/${this.deps.cfg.env.META_GRAPH_VERSION}`
  }

  async sync(account: AccountCreds, since: string): Promise<RichInsightsBatch> {
    if (!account.externalId) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 404, 'The account has no platform id yet')
    const token = await account.accessToken()
    const today = this.deps.clock.today('UTC')
    const from = contentLookbackStart(since, today)
    const { posts, listed, ended } = this.platform === 'instagram' ? await this.instagram(account, account.externalId, token, from, today) : await this.facebook(account, account.externalId, token, from, today)
    return {
      daily: dailyFromPosts(account.id, posts, from, today),
      posts,
      coveredFrom: listingCoveredFrom(listed.map((l) => l.publishedOn), ended),
      listed: listed.map((l) => l.id),
    }
  }

  private async instagram(account: AccountCreds, igUserId: string, token: string, from: string, today: string): Promise<Listing> {
    const { items, ended } = await this.paged<IgMedia>(`${this.base}/${igUserId}/media?${new URLSearchParams({ fields: 'id,caption,timestamp,like_count,comments_count,media_type,media_url,thumbnail_url', limit: '50', access_token: token })}`, (m) => m.timestamp, from)
    const listed = dated(items, (m) => m.timestamp)
    const out: InsightsPostRow[] = []
    // Per-post insights only for the posts kept (one call each).
    for (const { item: m, publishedOn } of keptPosts(listed, from, today)) {
      const ins = await this.insights(`${this.base}/${m.id}/insights`, token, ['views,reach,saved,shares', 'impressions,reach,saved', 'reach'])
      out.push({
        externalPostId: m.id,
        accountId: account.id,
        publishedOn,
        title: firstLine(m.caption),
        // A video's cover is `thumbnail_url`; an image or carousel's own `media_url` is its picture.
        thumbnailUrl: m.thumbnail_url ?? (m.media_type === 'VIDEO' ? undefined : m.media_url),
        views: ins.views ?? ins.impressions ?? 0,
        likes: count(m.like_count),
        comments: count(m.comments_count),
        shares: ins.shares ?? null,
        saves: ins.saved ?? null,
        reach: ins.reach ?? null,
      })
    }
    return { posts: out, listed, ended }
  }

  private async facebook(account: AccountCreds, pageId: string, token: string, from: string, today: string): Promise<Listing> {
    const fields = 'id,message,created_time,full_picture,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)'
    // No `since`: the newest posts are read even when older than `from`, and the listing's end is the Page's first post.
    const { items, ended } = await this.paged<FbPost>(`${this.base}/${pageId}/published_posts?${new URLSearchParams({ fields, limit: '50', access_token: token })}`, (p) => p.created_time, from)
    const listed = dated(items, (p) => p.created_time)
    const out: InsightsPostRow[] = []
    for (const { item: p, publishedOn } of keptPosts(listed, from, today)) {
      const ins = await this.insights(`${this.base}/${p.id}/insights`, token, ['post_media_view,post_total_media_view_unique', 'post_impressions,post_impressions_unique'])
      out.push({
        externalPostId: p.id,
        accountId: account.id,
        publishedOn,
        title: firstLine(p.message),
        thumbnailUrl: p.full_picture,
        views: ins.post_media_view ?? ins.post_impressions ?? 0,
        likes: count(p.reactions?.summary?.total_count),
        comments: count(p.comments?.summary?.total_count),
        shares: count(p.shares?.count),
        saves: null,
        reach: ins.post_total_media_view_unique ?? ins.post_impressions_unique ?? null,
      })
    }
    return { posts: out, listed, ended }
  }

  /** Newest-first pages until an item older than `from`, the page cap, or the end (`ended`: no further page). */
  private async paged<T>(url: string, at: (item: T) => string | undefined, from: string): Promise<{ items: T[]; ended: boolean }> {
    const items: T[] = []
    let next: string | undefined = url
    let ended = false
    for (let page = 0; next && page < MAX_PAGES; page++) {
      const res: Paged<T> = await httpJson<Paged<T>>(next, { retries: 1 }).catch(metaError)
      const data = res.data ?? []
      items.push(...data)
      ended = !res.paging?.next
      const oldest = data.length ? at(data[data.length - 1]!) : undefined
      next = oldest && utcDay(oldest) < from ? undefined : res.paging?.next
    }
    return { items, ended }
  }

  /** The first metric set the Graph version accepts; `{}` when none is (the counts from the post fields remain). */
  private async insights(url: string, token: string, metricSets: string[]): Promise<Record<string, number | undefined>> {
    for (const metric of metricSets) {
      try {
        const res = await httpJson<Paged<InsightValue>>(`${url}?${new URLSearchParams({ metric, access_token: token })}`, { retries: 1 })
        return insightValues(res.data)
      } catch (e) {
        if (e instanceof ProviderError && e.code === 'ERR_PLATFORM_REJECTED' && graphCode(e) === 100) continue
        metaError(e)
      }
    }
    return {}
  }
}
