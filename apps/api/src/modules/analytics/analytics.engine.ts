import { Injectable } from '@nestjs/common'
import { addDaysIso, daysBetweenIso, type Platform, type ThumbnailTone } from '@smm/shared'
import {
  ANALYTICS_HISTORY_DAYS,
  ANALYTICS_MAX_RANGE_DAYS,
  ANALYTICS_PLATFORMS,
  analyticsDataStart,
  type AnalyticsData,
  type AnalyticsFilters,
  type AnalyticsMeta,
  type ContentRow,
  type DailyPoint,
  type Metric,
  type PlatformRow,
  type SyncStatus,
} from '@smm/shared/analytics'
import { badRequest } from '../../common/app-errors.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'

/**
 * AnalyticsEngine (DESIGN §5.3 "Analytics"): a line-by-line port of the web mock's `buildAnalytics()` over rows
 * loaded from `metric_daily`, `workspace_rate_daily`, `account_baselines`, `analytics_calibration` and
 * `content_insights`. The mock worked on per-platform series × account share; here every account has its own rows
 * (the seed splits each platform series by audience share), and a platform in scope is the sum of its accounts.
 *
 * Two ways an account turns into a row for a window (REVIEW W4-1):
 * - **baseline** (sandbox seed): the platform-reported totals of a reference period scaled by the window/reference
 *   ratios of the daily series — exactly the mock's `BASE × ratio`;
 * - **raw** (live insights, no baseline): the sums of the synced daily columns.
 * The calibration row (sandbox only) aligns the seeded history with the Figma KPI deltas; without it the engine uses
 * identity calibration (`RATE_CAL = 1`, `PREV_CAL = {…: 1, engRate: 0}`).
 */

const H = ANALYTICS_HISTORY_DAYS
type Win = readonly [start: number, end: number]
const LAST_30: Win = [H - 30, H - 1]
const PREV_30: Win = [H - 60, H - 31]

/* ── Engine input (pure) ───────────────────────────────────────────── */

export type AccountSeries = {
  views: number[]
  engagements: number[]
  published: number[]
  failed: number[]
  /** Live insights columns (null where the platform reported nothing). */
  likes: (number | null)[]
  comments: (number | null)[]
  shares: (number | null)[]
  saves: (number | null)[]
  reach: (number | null)[]
  /** At least one `metric_daily` row in the 180-day history. */
  hasRows: boolean
}

export type Baseline = {
  /** Reference window as day indices (`[periodEnd − periodDays + 1, periodEnd]`). */
  ref: Win
  views: number
  reach: number | null
  likes: number
  comments: number
  shares: number
  saves: number | null
  engRate: number
  posts: number
}

export type EngineAccount = { id: string; platform: Platform; series: AccountSeries; baseline: Baseline | null }
export type EngineGroup = { key: string; label: string; platforms: Platform[]; accountIds: string[] }
export type EngineCalibration = { views: number; reach: number; likes: number; comments: number; shares: number; engagement: number; engRatePt: number; engRate: number; prevPosts: number }
export type EngineContent = {
  id: string
  postId: string | null
  title: string
  tone: ThumbnailTone
  publishedOn: string
  views: number
  engRate: number
  likes: number
  comments: number
  shares: number | null
  targets: { platform: Platform; accountId: string; weight: number }[]
}

export type EngineInput = {
  /** Last day of the 180-day history (index 179). */
  dataEnd: string
  accounts: EngineAccount[]
  groups: EngineGroup[]
  /** Workspace engagement rate %, per day index (null = not stored → derived from the accounts). */
  rate: (number | null)[]
  calibration: EngineCalibration | null
  content: EngineContent[]
  refreshedAt: number
  sync: Record<Platform, SyncStatus>
}

/** Rows as Prisma returns them (dates are UTC-midnight `Date`s of `@db.Date` columns). */
export type EngineRows = {
  dataEnd: string
  accounts: { id: string; platform: Platform }[]
  groups: EngineGroup[]
  metrics: {
    accountId: string
    date: Date
    views: number
    engagements: number
    published: number
    failed: number
    likes?: number | null
    comments?: number | null
    shares?: number | null
    saves?: number | null
    reach?: number | null
  }[]
  rates: { date: Date; rate: number }[]
  baselines: { accountId: string; periodEnd: Date; periodDays: number; views: number; reach: number | null; likes: number; comments: number; shares: number; saves: number | null; engRate: number; posts: number }[]
  calibration: EngineCalibration | null
  contents: {
    id: string
    postId: string | null
    title: string
    tone: ThumbnailTone
    publishedOn: Date
    views: number
    engRate: number
    likes: number
    comments: number
    shares: number | null
    targets: { position: number; platform: Platform; accountId: string; weight: number }[]
  }[]
  refreshedAt: number
  sync: Record<Platform, SyncStatus>
}

const isoOf = (d: Date) => d.toISOString().slice(0, 10)
const filled = <T>(v: T): T[] => Array.from({ length: H }, () => v)
/** Natural id order (`c2` before `c10`), so the seeded content keeps the mock's order. */
const byId = new Intl.Collator('en', { numeric: true }).compare

/** Map loaded rows onto 180-day per-account arrays (pure). */
export function buildEngineInput(rows: EngineRows): EngineInput {
  const index = (iso: string) => H - 1 - daysBetweenIso(iso, rows.dataEnd)
  const accounts = new Map<string, EngineAccount>()
  for (const a of rows.accounts) {
    accounts.set(a.id, {
      id: a.id,
      platform: a.platform,
      baseline: null,
      series: {
        views: filled(0),
        engagements: filled(0),
        published: filled(0),
        failed: filled(0),
        likes: filled<number | null>(null),
        comments: filled<number | null>(null),
        shares: filled<number | null>(null),
        saves: filled<number | null>(null),
        reach: filled<number | null>(null),
        hasRows: false,
      },
    })
  }
  for (const m of rows.metrics) {
    const a = accounts.get(m.accountId)
    const i = index(isoOf(m.date))
    if (!a || i < 0 || i >= H) continue
    const s = a.series
    s.views[i] = m.views
    s.engagements[i] = m.engagements
    s.published[i] = m.published
    s.failed[i] = m.failed
    s.likes[i] = m.likes ?? null
    s.comments[i] = m.comments ?? null
    s.shares[i] = m.shares ?? null
    s.saves[i] = m.saves ?? null
    s.reach[i] = m.reach ?? null
    s.hasRows = true
  }
  // Latest baseline per account whose period ends inside the history.
  for (const b of [...rows.baselines].sort((x, y) => y.periodEnd.getTime() - x.periodEnd.getTime())) {
    const a = accounts.get(b.accountId)
    const end = index(isoOf(b.periodEnd))
    if (!a || a.baseline || end < 0 || end >= H || b.periodDays < 1) continue
    a.baseline = { ref: [end - b.periodDays + 1, end], views: b.views, reach: b.reach, likes: b.likes, comments: b.comments, shares: b.shares, saves: b.saves, engRate: b.engRate, posts: b.posts }
  }
  const rate = filled<number | null>(null)
  for (const r of rows.rates) {
    const i = index(isoOf(r.date))
    if (i >= 0 && i < H) rate[i] = r.rate
  }
  return {
    dataEnd: rows.dataEnd,
    accounts: [...accounts.values()],
    groups: rows.groups,
    rate,
    calibration: rows.calibration,
    content: rows.contents
      .map((c) => ({
        id: c.id,
        postId: c.postId,
        title: c.title,
        tone: c.tone,
        publishedOn: isoOf(c.publishedOn),
        views: c.views,
        engRate: c.engRate,
        likes: c.likes,
        comments: c.comments,
        shares: c.shares,
        targets: [...c.targets].sort((x, y) => x.position - y.position).map((t) => ({ platform: t.platform, accountId: t.accountId, weight: t.weight })),
      }))
      .sort((x, y) => byId(x.id, y.id)),
    refreshedAt: rows.refreshedAt,
    sync: rows.sync,
  }
}

/* ── Aggregation (pure) ────────────────────────────────────────────── */

const sumRange = (arr: number[], [s, e]: Win) => {
  let total = 0
  for (let i = Math.max(0, s); i <= e; i++) total += arr[i] ?? 0
  return total
}
/** Σ of the non-null values, or null when every value in the window is null. */
const sumNullable = (arr: (number | null)[], [s, e]: Win) => {
  let total: number | null = null
  for (let i = Math.max(0, s); i <= e; i++) {
    const v = arr[i]
    if (v !== null && v !== undefined) total = (total ?? 0) + v
  }
  return total
}
const ratio = (arr: number[], w: Win, ref: Win) => {
  const base = sumRange(arr, ref)
  return base > 0 ? sumRange(arr, w) / base : 0
}

type AccountRow = Omit<PlatformRow, 'platform' | 'engagements'>

/** One account over window `w` (the mock's `platformRow` for a single account). */
function accountRow(a: EngineAccount, w: Win): AccountRow {
  const s = a.series
  const b = a.baseline
  if (b) {
    const vr = ratio(s.views, w, b.ref)
    const er = ratio(s.engagements, w, b.ref)
    const tr = ratio(s.published, w, b.ref)
    return {
      views: b.views * vr,
      reach: b.reach === null ? null : b.reach * vr,
      likes: b.likes * er,
      comments: b.comments * er,
      shares: b.shares * er,
      saves: b.saves === null ? null : b.saves * er,
      engRate: vr > 0 ? b.engRate * (er / vr) : b.engRate,
      posts: b.posts * tr,
    }
  }
  const views = sumRange(s.views, w)
  return {
    views,
    reach: sumNullable(s.reach, w),
    likes: sumNullable(s.likes, w) ?? 0,
    comments: sumNullable(s.comments, w) ?? 0,
    shares: sumNullable(s.shares, w) ?? 0,
    saves: sumNullable(s.saves, w),
    engRate: views > 0 ? (sumRange(s.engagements, w) / views) * 100 : 0,
    posts: sumRange(s.published, w),
  }
}

/** A platform in scope = Σ of its accounts; the rate is the views-weighted blend of the account rates. */
function platformRow(platform: Platform, accounts: EngineAccount[], w: Win): PlatformRow {
  const rows = accounts.map((a) => accountRow(a, w))
  if (rows.length === 1) {
    const r = rows[0]!
    return { platform, ...r, engagements: r.likes + r.comments + r.shares }
  }
  const sum = (k: 'views' | 'likes' | 'comments' | 'shares' | 'posts') => rows.reduce((acc, r) => acc + r[k], 0)
  const nullable = (k: 'reach' | 'saves') => rows.reduce<number | null>((acc, r) => (r[k] === null ? acc : (acc ?? 0) + r[k]!), null)
  const views = sum('views')
  const likes = sum('likes')
  const comments = sum('comments')
  const shares = sum('shares')
  return {
    platform,
    views,
    reach: nullable('reach'),
    likes,
    comments,
    shares,
    saves: nullable('saves'),
    engagements: likes + comments + shares,
    engRate: views > 0 ? rows.reduce((acc, r) => acc + r.views * r.engRate, 0) / views : (rows[0]?.engRate ?? 0),
    posts: sum('posts'),
  }
}

type Totals = { views: number; reach: number | null; likes: number; comments: number; shares: number; engRate: number; posts: number; engagement: number }

function totals(rows: PlatformRow[], rateCal: number): Totals {
  const sum = (k: 'views' | 'likes' | 'comments' | 'shares' | 'posts') => rows.reduce((a, r) => a + r[k], 0)
  const reachRows = rows.filter((r) => r.reach !== null)
  const views = sum('views')
  const likes = sum('likes')
  const comments = sum('comments')
  const shares = sum('shares')
  return {
    views,
    reach: reachRows.length ? reachRows.reduce((a, r) => a + (r.reach ?? 0), 0) : null,
    likes,
    comments,
    shares,
    // Views-weighted blend of platform rates, calibrated to the workspace figure.
    engRate: views ? (rows.reduce((a, r) => a + r.views * r.engRate, 0) / views) * rateCal : 0,
    posts: sum('posts'),
    engagement: likes + comments + shares + rows.reduce((a, r) => a + (r.saves ?? 0), 0),
  }
}

type PrevCal = { views: number; reach: number; likes: number; comments: number; shares: number; engagement: number; engRate: number; posts: number }
const IDENTITY_PREV_CAL: PrevCal = { views: 1, reach: 1, likes: 1, comments: 1, shares: 1, engagement: 1, engRate: 0, posts: 1 }

const byPlatform = (accounts: EngineAccount[]) => {
  const map = new Map<Platform, EngineAccount[]>()
  for (const a of accounts) map.set(a.platform, [...(map.get(a.platform) ?? []), a])
  return map
}

/**
 * `RATE_CAL` and `PREV_CAL` of the mock, from the whole workspace (every account, every platform). Computed per
 * request from the rows already loaded — cheap — so there is no memo to go stale when a worker syncs (REVIEW W4-4).
 */
export function calibrationFactors(input: EngineInput): { rateCal: number; prev: PrevCal } {
  const cal = input.calibration
  if (!cal) return { rateCal: 1, prev: IDENTITY_PREV_CAL }
  const all = byPlatform(input.accounts)
  const rowsFor = (w: Win) => ANALYTICS_PLATFORMS.map((p) => platformRow(p, all.get(p) ?? [], w))
  const last = rowsFor(LAST_30)
  const views = last.reduce((a, r) => a + r.views, 0)
  const blended = views ? last.reduce((a, r) => a + r.views * r.engRate, 0) / views : 0
  const rateCal = blended ? cal.engRate / blended : 1
  const cur = totals(last, rateCal)
  const prev = totals(rowsFor(PREV_30), rateCal)
  const k = (c: number | null, p: number | null, pct: number) => (c === null || p === null || p === 0 ? 1 : c / (1 + pct / 100) / p)
  return {
    rateCal,
    prev: {
      views: k(cur.views, prev.views, cal.views),
      reach: k(cur.reach, prev.reach, cal.reach),
      likes: k(cur.likes, prev.likes, cal.likes),
      comments: k(cur.comments, prev.comments, cal.comments),
      shares: k(cur.shares, prev.shares, cal.shares),
      engagement: k(cur.engagement, prev.engagement, cal.engagement),
      engRate: cur.engRate - cal.engRatePt - prev.engRate,
      posts: prev.posts ? cal.prevPosts / prev.posts : 1,
    },
  }
}

const pctDelta = (cur: number | null, prev: number | null, k: number) => (cur === null || prev === null || prev === 0 ? null : (cur / (prev * k) - 1) * 100)

export type AnalyticsComputation = {
  data: AnalyticsData
  /** likes + comments + shares + saves over the window, delta via calibration key `engagement` (Overview). */
  engagement: Metric
  /** Views change % per visible platform vs the previous window (Overview platform split). */
  platformViewsDelta: Partial<Record<Platform, number | null>>
}

/** The analytics view for `f` (the mock's `buildAnalytics`). Throws 400 for an unknown account filter. */
export function computeAnalytics(input: EngineInput, f: AnalyticsFilters): AnalyticsComputation {
  const group = f.account === 'all' ? null : (input.groups.find((g) => g.key === f.account) ?? null)
  if (f.account !== 'all' && !group) throw badRequest('Unknown account filter.', { account: f.account })
  const members = group ? new Set(group.accountIds) : null
  const scope = members ? input.accounts.filter((a) => members.has(a.id)) : input.accounts
  const scopeByPlatform = byPlatform(scope)

  const index = (iso: string) => H - 1 - daysBetweenIso(iso, input.dataEnd)
  const isoFromIndex = (i: number) => addDaysIso(input.dataEnd, i - (H - 1))
  const start = Math.max(index(f.from), H - ANALYTICS_MAX_RANGE_DAYS)
  const end = Math.min(index(f.to), H - 1)
  const days = end - start + 1
  const w: Win = [start, end]
  const prevW: Win = [start - days, start - 1]

  const platforms = ANALYTICS_PLATFORMS.filter((p) => (f.platform === 'all' || f.platform === p) && scopeByPlatform.has(p))
  const hasData = scope.some((a) => a.series.hasRows)

  const base = { window: { from: isoFromIndex(start), to: isoFromIndex(end), days }, refreshedAt: input.refreshedAt, sync: input.sync, platforms }
  const zero: Metric = { value: null, delta: null }
  if (!hasData || platforms.length === 0) {
    return {
      data: {
        ...base,
        empty: hasData ? 'no-match' : 'no-data',
        metrics: { views: zero, reach: zero, likes: zero, comments: zero, shares: zero, engRate: zero, posts: zero },
        reachExcludes: [],
        daily: [],
        byPlatform: [],
        content: [],
      },
      engagement: zero,
      platformViewsDelta: {},
    }
  }

  const { rateCal, prev: PREV_CAL } = calibrationFactors(input)
  const rows = platforms.map((p) => platformRow(p, scopeByPlatform.get(p)!, w))
  const prevRows = platforms.map((p) => platformRow(p, scopeByPlatform.get(p)!, prevW))
  const cur = totals(rows, rateCal)
  const prev = totals(prevRows, rateCal)

  // Daily series; the rate line is scaled by this subset's engagement/views ratio vs. the workspace's.
  const daily: DailyPoint[] = []
  for (let i = start; i <= end; i++) {
    let views = 0
    let eng = 0
    let allViews = 0
    let allEng = 0
    const point: DailyPoint = { date: isoFromIndex(i), engagements: 0, rate: 0, published: 0, failed: 0 }
    for (const a of input.accounts) {
      allViews += a.series.views[i]!
      allEng += a.series.engagements[i]!
    }
    for (const p of platforms) {
      let pv = 0
      for (const a of scopeByPlatform.get(p)!) {
        const s = a.series
        pv += s.views[i]!
        eng += s.engagements[i]!
        point.published += s.published[i]!
        point.failed += s.failed[i]!
      }
      point[p] = Math.round(pv)
      views += pv
    }
    const workspaceRate = input.rate[i] ?? (allViews ? (allEng / allViews) * 100 : 0)
    point.engagements = Math.round(eng)
    point.rate = views && allEng && allViews ? Math.round(workspaceRate * (eng / views / (allEng / allViews)) * 100) / 100 : 0
    point.published = Math.round(point.published)
    point.failed = Math.round(point.failed)
    daily.push(point)
  }

  const content = contentRows(input.content, base.window, new Set(platforms), members)

  return {
    data: {
      ...base,
      empty: false,
      metrics: {
        views: { value: cur.views, delta: pctDelta(cur.views, prev.views, PREV_CAL.views) },
        reach: { value: cur.reach, delta: pctDelta(cur.reach, prev.reach, PREV_CAL.reach) },
        likes: { value: cur.likes, delta: pctDelta(cur.likes, prev.likes, PREV_CAL.likes) },
        comments: { value: cur.comments, delta: pctDelta(cur.comments, prev.comments, PREV_CAL.comments) },
        shares: { value: cur.shares, delta: pctDelta(cur.shares, prev.shares, PREV_CAL.shares) },
        engRate: { value: cur.engRate, delta: cur.engRate - prev.engRate - PREV_CAL.engRate },
        posts: { value: Math.round(cur.posts), delta: Math.round(cur.posts) - Math.round(prev.posts * PREV_CAL.posts) },
      },
      reachExcludes: rows.filter((r) => r.reach === null).map((r) => r.platform),
      daily,
      byPlatform: rows,
      content,
    },
    engagement: { value: cur.engagement, delta: pctDelta(cur.engagement, prev.engagement, PREV_CAL.engagement) },
    platformViewsDelta: Object.fromEntries(rows.map((r, i) => [r.platform, pctDelta(r.views, prevRows[i]!.views, PREV_CAL.views)])),
  }
}

/**
 * Content published in the window, with each row's totals weighted by the targets in scope. Rows of the same Relay
 * post (one per platform post, as live sync stores them — REVIEW W4-2) merge into one: summed counts, the platforms
 * of every target, views-weighted engagement rate.
 */
function contentRows(content: EngineContent[], window: { from: string; to: string }, visible: Set<Platform>, members: Set<string> | null): ContentRow[] {
  type Acc = { row: ContentRow; views: number; likes: number; comments: number; shares: number | null; rateWeight: number }
  const merged = new Map<string, Acc>()
  for (const c of content) {
    if (c.publishedOn < window.from || c.publishedOn > window.to) continue
    const targets = c.targets.filter((t) => visible.has(t.platform) && (!members || members.has(t.accountId)))
    if (!targets.length) continue
    const weight = targets.reduce((a, t) => a + t.weight, 0)
    const views = c.views * weight
    const key = c.postId ?? `content:${c.id}`
    const acc = merged.get(key)
    if (!acc) {
      merged.set(key, {
        row: { id: c.id, title: c.title, tone: c.tone, publishedAt: c.publishedOn, platforms: [...new Set(targets.map((t) => t.platform))], views: 0, engRate: c.engRate, likes: 0, comments: 0, shares: null },
        views,
        likes: c.likes * weight,
        comments: c.comments * weight,
        shares: c.shares === null ? null : c.shares * weight,
        rateWeight: views * c.engRate,
      })
      continue
    }
    acc.views += views
    acc.likes += c.likes * weight
    acc.comments += c.comments * weight
    acc.shares = c.shares === null ? acc.shares : (acc.shares ?? 0) + c.shares * weight
    acc.rateWeight += views * c.engRate
    if (c.publishedOn < acc.row.publishedAt) acc.row.publishedAt = c.publishedOn
    for (const t of targets) if (!acc.row.platforms.includes(t.platform)) acc.row.platforms.push(t.platform)
    acc.row.engRate = acc.views ? Math.round((acc.rateWeight / acc.views) * 10) / 10 : acc.row.engRate
  }
  return [...merged.values()].map((a) => ({
    ...a.row,
    views: Math.round(a.views),
    likes: Math.round(a.likes),
    comments: Math.round(a.comments),
    shares: a.shares === null ? null : Math.round(a.shares),
  }))
}

/* ── Loader (Nest) ─────────────────────────────────────────────────── */

const utcDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

/**
 * Loads a workspace's analytics rows and runs the pure engine. Exported from `AnalyticsModule` for Overview, which
 * calls `compute()` with the same filters as `GET /api/analytics` so both screens always agree.
 */
@Injectable()
export class AnalyticsEngine {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  /** Last day of data: the newest `metric_daily` date, capped at today in the workspace zone (today when empty). */
  async dataEnd(workspaceId: string): Promise<string> {
    const [ws, agg] = await Promise.all([
      this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timeZone: true } }),
      this.prisma.metricDaily.aggregate({ where: { workspaceId }, _max: { date: true } }),
    ])
    const today = this.clock.today(ws?.timeZone ?? 'UTC')
    const newest = agg._max.date ? isoOf(agg._max.date) : null
    return newest && newest < today ? newest : today
  }

  /** `GET /api/analytics/meta` (#9): account groups in position order. */
  async meta(workspaceId: string): Promise<AnalyticsMeta> {
    const [dataEnd, groups] = await Promise.all([this.dataEnd(workspaceId), this.groups(workspaceId)])
    return {
      dataStart: analyticsDataStart(dataEnd),
      dataEnd,
      maxRangeDays: ANALYTICS_MAX_RANGE_DAYS,
      historyDays: ANALYTICS_HISTORY_DAYS,
      accounts: groups.map((g) => ({ value: g.key, label: g.label, platforms: g.platforms, accountIds: g.accountIds })),
    }
  }

  /** Every row the engine needs for one workspace. */
  async load(workspaceId: string): Promise<EngineInput> {
    const dataEnd = await this.dataEnd(workspaceId)
    const first = utcDate(addDaysIso(dataEnd, -(H - 1)))
    const last = utcDate(dataEnd)
    const [ws, accounts, groups, metrics, rates, baselines, calibration, contents, syncStates] = await Promise.all([
      this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { analyticsRefreshedAt: true } }),
      this.prisma.socialAccount.findMany({ where: { workspaceId, deletedAt: null }, select: { id: true, platform: true }, orderBy: { position: 'asc' } }),
      this.groups(workspaceId),
      this.prisma.metricDaily.findMany({
        where: { workspaceId, date: { gte: first, lte: last } },
        select: { accountId: true, date: true, views: true, engagements: true, published: true, failed: true, likes: true, comments: true, shares: true, saves: true, reach: true },
      }),
      this.prisma.workspaceRateDaily.findMany({ where: { workspaceId, date: { gte: first, lte: last } }, select: { date: true, rate: true } }),
      this.prisma.accountBaseline.findMany({ where: { workspaceId, periodEnd: { lte: last } } }),
      this.prisma.analyticsCalibration.findUnique({ where: { workspaceId } }),
      this.prisma.contentInsight.findMany({
        where: { workspaceId, removedAt: null, publishedOn: { gte: utcDate(analyticsDataStart(dataEnd)), lte: last } },
        include: { targets: { select: { position: true, platform: true, accountId: true, weight: true } } },
      }),
      this.prisma.providerSyncState.findMany({ where: { workspaceId } }),
    ])
    const lastSync = syncStates.reduce((a, s) => Math.max(a, s.lastSyncAt.getTime()), 0)
    const refreshedAt = ws?.analyticsRefreshedAt?.getTime() ?? (lastSync || this.clock.nowMs())
    const sync = Object.fromEntries(
      ANALYTICS_PLATFORMS.map((p): [Platform, SyncStatus] => {
        const s = syncStates.find((x) => x.platform === p)
        if (!s) return [p, { status: 'ok', lastSyncAt: refreshedAt }]
        return [p, { status: s.status, lastSyncAt: s.lastSyncAt.getTime(), ...(s.code !== null ? { code: s.code } : {}) }]
      }),
    ) as Record<Platform, SyncStatus>
    return buildEngineInput({
      dataEnd,
      accounts,
      groups,
      metrics,
      rates,
      baselines,
      calibration: calibration ? { views: calibration.views, reach: calibration.reach, likes: calibration.likes, comments: calibration.comments, shares: calibration.shares, engagement: calibration.engagement, engRatePt: calibration.engRatePt, engRate: calibration.engRate, prevPosts: calibration.prevPosts } : null,
      contents,
      refreshedAt,
      sync,
    })
  }

  /** Load + compute (Overview and `GET /api/analytics`). */
  async compute(workspaceId: string, filters: AnalyticsFilters): Promise<AnalyticsComputation> {
    return computeAnalytics(await this.load(workspaceId), filters)
  }

  private async groups(workspaceId: string): Promise<EngineGroup[]> {
    const rows = await this.prisma.accountGroup.findMany({
      where: { workspaceId },
      orderBy: { position: 'asc' },
      include: { members: { select: { accountId: true }, orderBy: { account: { position: 'asc' } } } },
    })
    return rows.map((g) => ({ key: g.key, label: g.label, platforms: g.platforms, accountIds: g.members.map((m) => m.accountId) }))
  }
}
