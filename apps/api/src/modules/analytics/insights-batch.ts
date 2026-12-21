import { addDaysIso } from '@smm/shared'
import { ANALYTICS_MAX_RANGE_DAYS } from '@smm/shared/analytics'
import type { InsightsBatch } from '../../providers/provider.types.js'

/**
 * `InsightsBatch` (foundation, `provider.types.ts`) plus the optional live columns that `metric_daily` gained for
 * REVIEW W4-1 (likes, comments, shares, saves, reach) and a post title. Live providers return this richer shape —
 * it is assignable to `InsightsBatch` — and `InsightsSyncService` stores whatever is present.
 */
export type InsightsDailyRow = InsightsBatch['daily'][number] & {
  likes?: number | null
  comments?: number | null
  shares?: number | null
  saves?: number | null
  reach?: number | null
}

export type InsightsPostRow = InsightsBatch['posts'][number] & {
  /** Caption / video title, used when the post was not published through Relay. */
  title?: string
  /** The platform's preview image of the post (https; platform CDN links may expire, so every sync refreshes it). */
  thumbnailUrl?: string
}

export type RichInsightsBatch = {
  daily: InsightsDailyRow[]
  posts: InsightsPostRow[]
  /**
   * `listed` holds EVERY post of the account published on or after this day (UTC): a stored post of that range that is
   * missing was deleted (or hidden) on the platform. Omitted when the listing is not known to be complete.
   */
  coveredFrom?: string
  /** Platform ids of every post the listing returned (`posts` keeps only some of them). Defaults to `posts`. */
  listed?: string[]
}

/** Merge per-day rows of one account (several API calls may each contribute columns for the same day). */
export function mergeDaily(rows: InsightsDailyRow[]): InsightsDailyRow[] {
  const byKey = new Map<string, InsightsDailyRow>()
  for (const r of rows) {
    const key = `${r.accountId}|${r.date}`
    const prev = byKey.get(key)
    if (!prev) {
      byKey.set(key, { ...r })
      continue
    }
    byKey.set(key, {
      accountId: r.accountId,
      date: r.date,
      views: prev.views + r.views,
      engagements: prev.engagements + r.engagements,
      published: prev.published + r.published,
      failed: prev.failed + r.failed,
      likes: addNullable(prev.likes, r.likes),
      comments: addNullable(prev.comments, r.comments),
      shares: addNullable(prev.shares, r.shares),
      saves: addNullable(prev.saves, r.saves),
      reach: addNullable(prev.reach, r.reach),
    })
  }
  return [...byKey.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

const addNullable = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined ? (b ?? null) : b === null || b === undefined ? a : a + b)

/**
 * First day whose content a live sync re-reads: the selectable analytics window (90 days) or further back when the
 * daily history needs it (`since` = last stored day − 3, or the 180-day backfill of a first sync).
 */
export function contentLookbackStart(since: string, today: string): string {
  const window = addDaysIso(today, -(ANALYTICS_MAX_RANGE_DAYS - 1))
  return since < window ? since : window
}

/**
 * Daily rows for platforms whose APIs only report lifetime counts per post (TikTok Display API, Instagram media
 * insights, Facebook post insights): each post's counts are attributed to the day it was published. Every day of
 * `[from, to]` gets a row (zeros where nothing was published), so a re-sync also clears days whose posts were
 * deleted. An account with no post in the range yields no rows (the engine then reports "Not enough data yet").
 */
export function dailyFromPosts(accountId: string, posts: InsightsPostRow[], from: string, to: string): InsightsDailyRow[] {
  const inRange = posts.filter((p) => p.publishedOn >= from && p.publishedOn <= to)
  if (!inRange.length) return []
  const rows = new Map<string, InsightsDailyRow>()
  for (let day = from; day <= to; day = addDaysIso(day, 1)) {
    rows.set(day, { accountId, date: day, views: 0, engagements: 0, published: 0, failed: 0, likes: 0, comments: 0, shares: null, saves: null, reach: null })
  }
  for (const p of inRange) {
    const r = rows.get(p.publishedOn)!
    r.views += p.views
    r.engagements += p.likes + p.comments + (p.shares ?? 0)
    r.published += 1
    r.likes = (r.likes ?? 0) + p.likes
    r.comments = (r.comments ?? 0) + p.comments
    r.shares = addNullable(r.shares, p.shares)
    r.saves = addNullable(r.saves, p.saves)
    r.reach = addNullable(r.reach, p.reach)
  }
  return [...rows.values()]
}

/** `coveredFrom` of a listing read to its very end: every post the account has is in it. */
export const LISTING_START = '1970-01-01'

/**
 * First day a newest-first listing covers completely, from the publish days of every row it returned: all of them when
 * it reached the end, else the day after its oldest row (the next page may hold more posts of that day). Undefined when
 * a cut-off listing returned no row.
 */
export function listingCoveredFrom(days: string[], ended: boolean): string | undefined {
  if (ended) return LISTING_START
  const oldest = days.reduce<string | undefined>((min, d) => (!min || d < min ? d : min), undefined)
  return oldest ? addDaysIso(oldest, 1) : undefined
}

/** Every account keeps at least its latest posts, however old, so the Engagement page always has its recent posts. */
export const RECENT_POSTS_KEPT = 20

/**
 * The posts a sync stores: every post of `[from, today]` plus the account's newest `RECENT_POSTS_KEPT` overall (older
 * ones included), newest first. Analytics still read only their date range.
 */
export function keptPosts<T extends { publishedOn: string }>(items: T[], from: string, today: string): T[] {
  const newestFirst = items.filter((p) => p.publishedOn <= today).sort((a, b) => (a.publishedOn < b.publishedOn ? 1 : a.publishedOn > b.publishedOn ? -1 : 0))
  return newestFirst.filter((p, i) => p.publishedOn >= from || i < RECENT_POSTS_KEPT)
}

/** `YYYY-MM-DD` (UTC) of a platform timestamp: ISO string, or epoch seconds (TikTok `create_time`). */
export function utcDay(ts: string | number): string {
  return new Date(typeof ts === 'number' ? ts * 1000 : ts).toISOString().slice(0, 10)
}

/** Non-negative finite number from an API value (`"123"`, 123, undefined → 0). */
export function count(v: unknown): number {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : 0
  return Number.isFinite(n) && n > 0 ? n : 0
}
