import {
  accountDisplayLabel,
  accountLabel,
  addDaysIso,
  compactCount,
  dateInZone,
  formatMonthDayIn,
  formatTimeIn,
  formatWeekdayIn,
  JobErrorSchema,
  PLATFORM_LABEL,
  round1,
  type Platform,
} from '@smm/shared'
import type { AttentionItem, OverviewData, PostSummary, RecentPost, TrendPoint } from '@smm/shared/overview'
import type { AnalyticsComputation } from '../analytics/analytics.engine.js'

/**
 * Overview (DESIGN §5.3 "Overview") as pure functions over rows the service loads, so every rule is unit-testable
 * without a database. Overview has no table of its own: KPIs, split and trend come from the same `AnalyticsEngine`
 * computation as `GET /api/analytics` (both screens always agree); the lists come from `publish_targets` and
 * `social_accounts`.
 */

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
/** Upper bound of the sparkline's fixed 0–200 domain that the window's busiest day maps to. */
const SPARK_PEAK = 180

/* ── KPIs, platform split, trend (AnalyticsEngine) ─────────────────── */

type Kpis = Pick<OverviewData['metrics'], 'published' | 'views' | 'engagement' | 'engagementRate'> & Pick<OverviewData, 'platformSplit' | 'trend'>

/** `null` (no data / no previous window) reads as 0, which is what the cards print for an empty scope. */
const n = (v: number | null | undefined) => v ?? 0
/** Avoid `-0` in JSON-equal comparisons (Math.round(-0.2) is -0). */
const clean = (v: number) => (Object.is(v, -0) ? 0 : v)

/**
 * Platform split footer: whole thousands like the Figma ("612K" · "86K") and the Analytics comparison table, millions
 * as "1.70M". (`compactCount` would print "86.0K", and §9.8 #5 changes only the split's deltas.)
 */
export function splitCount(v: number) {
  if (v >= 999_500) return `${(v / 1_000_000).toFixed(2)}M`
  if (v >= 1000) return `${Math.round(v / 1000)}K`
  return String(Math.round(v))
}

/** The views/engagement points of the window; an empty scope still gets one zero point per day so the chart draws. */
export function trendPoints(c: AnalyticsComputation): TrendPoint[] {
  const { daily, platforms, window } = c.data
  if (daily.length === 0) {
    return Array.from({ length: window.days }, (_, i) => ({ date: addDaysIso(window.from, i), views: 0, engagement: 0, spark: 0 }))
  }
  const points = daily.map((d) => ({ date: d.date, views: platforms.reduce((sum, p) => sum + (d[p] ?? 0), 0), engagement: d.engagements }))
  const peak = points.reduce((max, p) => Math.max(max, p.views), 0)
  return points.map((p) => ({ ...p, spark: peak > 0 ? round1((p.views / peak) * SPARK_PEAK) : 0 }))
}

/** Published / views / engagement / engagement-rate cards, the per-platform footer and the chart (DESIGN §5.3). */
export function overviewKpis(c: AnalyticsComputation): Kpis {
  const m = c.data.metrics
  return {
    published: { value: n(m.posts.value), delta: n(m.posts.delta) },
    views: { value: compactCount(n(m.views.value)), deltaPct: clean(round1(n(m.views.delta))) },
    engagement: { value: compactCount(n(c.engagement.value)), deltaPct: clean(round1(n(c.engagement.delta))) },
    engagementRate: { value: round1(n(m.engRate.value)), deltaPt: clean(round1(n(m.engRate.delta))) },
    platformSplit: c.data.byPlatform.map((r) => ({ platform: r.platform, value: splitCount(r.views), deltaPct: clean(Math.round(n(c.platformViewsDelta[r.platform]))) })),
    trend: trendPoints(c),
  }
}

/* ── Needs attention ───────────────────────────────────────────────── */

export type FailedTargetRow = {
  id: string
  platform: Platform
  error: unknown
  post: { title: string }
  account: { platform: Platform; name: string; handle: string }
}

export type ReauthAccountRow = { id: string; platform: Platform; name: string; handle: string; tokenExpiresAt: Date | null }

/** Failed target → row. A reconnect remedy needs the drawer (which explains it), everything else retries in place. */
export function failedItem(t: FailedTargetRow): AttentionItem {
  const error = JobErrorSchema.safeParse(t.error)
  return {
    id: t.id,
    kind: 'failed',
    platform: t.platform,
    title: t.post.title,
    context: `${PLATFORM_LABEL[t.platform]} · ${accountDisplayLabel(t.account)}`,
    reason: error.success ? error.data.short : 'Publishing failed',
    action: error.success && error.data.remedy === 'reconnect' ? 'details' : 'retry',
  }
}

/** Token state of a `reauth` account: days left (ceil, like the Accounts card), or expired / unknown. */
function tokenDaysLeft(a: ReauthAccountRow, now: Date): number | null {
  if (!a.tokenExpiresAt) return null
  const left = a.tokenExpiresAt.getTime() - now.getTime()
  return left > 0 ? Math.ceil(left / DAY_MS) : null
}

/** Reauth account → row ("Instagram · token expires in 2 days", "Facebook Page · token expired"). */
export function reauthItem(a: ReauthAccountRow, now: Date): AttentionItem {
  const days = tokenDaysLeft(a, now)
  const left = days === null ? null : `${days} ${days === 1 ? 'day' : 'days'}`
  const where = a.platform === 'facebook' ? 'Facebook Page' : PLATFORM_LABEL[a.platform]
  return {
    id: a.id,
    kind: 'reauth',
    platform: a.platform,
    title: accountLabel(a),
    context: left ? `${where} · token expires in ${left}` : `${where} · token expired`,
    reason: left ? `Token expires in ${left}` : 'Token expired',
    action: 'reconnect',
  }
}

/* ── Upcoming & recent ─────────────────────────────────────────────── */

export type ListPostRow = {
  id: string
  title: string
  tone: PostSummary['tone']
  targets: { platform: Platform; status: string }[]
}

/** Distinct platforms of `targets` in target order. */
const platformsOf = (targets: { platform: Platform }[]) => [...new Set(targets.map((t) => t.platform))]

type WhenLabels = { when: string; whenShort: string; next: string }

/** "Today · 4:30 PM" / "Tomorrow · 9:00 AM" / "Sun, Nov 23 · 6:00 PM" (+ the short and "next" forms), workspace zone. */
export function whenLabels(at: Date, now: Date, tz: string): WhenLabels {
  const today = dateInZone(now, tz)
  const day = dateInZone(at, tz)
  const time = formatTimeIn(at, tz)
  if (day === today) return { when: `Today · ${time}`, whenShort: `Today · ${time}`, next: `today at ${time}` }
  if (day === addDaysIso(today, 1)) return { when: `Tomorrow · ${time}`, whenShort: `Tomorrow · ${time}`, next: `tomorrow at ${time}` }
  const weekday = formatWeekdayIn(at, tz)
  const date = `${weekday}, ${formatMonthDayIn(at, tz)}`
  return { when: `${date} · ${time}`, whenShort: `${weekday} · ${time}`, next: `${date} at ${time}` }
}

/** Upcoming post row; `at` = its earliest scheduled target still ahead. Cancelled targets don't count as platforms. */
export function upcomingItem(post: ListPostRow, at: Date, now: Date, tz: string): PostSummary {
  const { when, whenShort } = whenLabels(at, now, tz)
  return { id: post.id, title: post.title, when, whenShort, tone: post.tone, platforms: platformsOf(post.targets.filter((t) => t.status !== 'cancelled')) }
}

/** "1h ago" (whole hours, at least 1) the same day in the workspace zone, "Yesterday" before that (the list spans 24 h). */
export function recentRelative(at: Date, now: Date, tz: string): string {
  if (dateInZone(at, tz) !== dateInZone(now, tz)) return 'Yesterday'
  return `${Math.max(1, Math.floor((now.getTime() - at.getTime()) / HOUR_MS))}h ago`
}

/** Recently published row; `at` = its latest publish in the window, `views` = Σ linked content insights. */
export function recentItem(post: ListPostRow, at: Date, views: number, now: Date, tz: string): RecentPost {
  const relative = recentRelative(at, now, tz)
  return {
    id: post.id,
    title: post.title,
    when: relative,
    whenShort: relative,
    meta: `${relative} · ${compactCount(views)} views`,
    tone: post.tone,
    platforms: platformsOf(post.targets.filter((t) => t.status === 'published')),
  }
}

/* ── Whole page ────────────────────────────────────────────────────── */

export type OverviewInput = {
  now: Date
  /** Workspace IANA zone. */
  timeZone: string
  analytics: AnalyticsComputation
  /** Targets in status `scheduled` on live posts. */
  scheduledCount: number
  /** Failed targets on live posts (all of them, for the count). */
  failedCount: number
  /** The failed rows to list, newest schedule first (may be capped below `failedCount`). */
  failed: FailedTargetRow[]
  /** `reauth` accounts in account order. */
  reauth: ReauthAccountRow[]
  /** Upcoming posts in time order with their next time (the first one is "next"). */
  upcoming: { post: ListPostRow; at: Date }[]
  /** Recently published posts, newest first, with their views. */
  recent: { post: ListPostRow; at: Date; views: number }[]
}

export function buildOverview(i: OverviewInput): OverviewData {
  const { platformSplit, trend, ...kpis } = overviewKpis(i.analytics)
  const next = i.upcoming[0]
  const nextLabels = next ? whenLabels(next.at, i.now, i.timeZone) : null
  return {
    metrics: {
      published: kpis.published,
      scheduled: {
        value: i.scheduledCount,
        nextAt: next ? formatTimeIn(next.at, i.timeZone) : '—',
        nextLabel: nextLabels ? nextLabels.next : 'nothing scheduled',
      },
      attention: { failed: i.failedCount, reauth: i.reauth.length },
      views: kpis.views,
      engagement: kpis.engagement,
      engagementRate: kpis.engagementRate,
    },
    platformSplit,
    trend,
    attention: [...i.failed.map(failedItem), ...i.reauth.map((a) => reauthItem(a, i.now))],
    upcoming: i.upcoming.map((u) => upcomingItem(u.post, u.at, i.now, i.timeZone)),
    recent: i.recent.map((r) => recentItem(r.post, r.at, r.views, i.now, i.timeZone)),
  }
}
