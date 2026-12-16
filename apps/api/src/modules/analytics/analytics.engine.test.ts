import { addDaysIso, type Platform } from '@smm/shared'
import type { AnalyticsData, AnalyticsFilters, ContentRow, PlatformRow, SyncStatus } from '@smm/shared/analytics'
import { describe, expect, it } from 'vitest'
import { CANONICAL_ACCOUNT_GROUPS, CANONICAL_ACCOUNTS } from '../../seed/canonical.js'
import { BASE, buildHistory, CONTENT, CONTENT_POST_ID, DESIGN_KPI, FIXTURE_DATA_END, fixtureRows, HISTORY_DAYS } from '../../seed/lib/analytics-fixture.js'
import { SEED_NOW } from '../../seed/lib/time.js'
import { buildEngineInput, computeAnalytics, type EngineInput, type EngineRows } from './analytics.engine.js'

/* ── Engine input exactly as the seed stores it ────────────────────── */

const SYNC_AT = SEED_NOW.getTime() - 14 * 60_000
const SYNC: Record<Platform, SyncStatus> = {
  tiktok: { status: 'ok', lastSyncAt: SYNC_AT },
  instagram: { status: 'ok', lastSyncAt: SYNC_AT },
  youtube: { status: 'ok', lastSyncAt: SYNC_AT },
  facebook: { status: 'ok', lastSyncAt: SYNC_AT },
}

function seedRows(): EngineRows {
  const rows = fixtureRows()
  return {
    dataEnd: FIXTURE_DATA_END,
    accounts: CANONICAL_ACCOUNTS(SEED_NOW).map((a) => ({ id: a.id, platform: a.platform })),
    groups: CANONICAL_ACCOUNT_GROUPS.map((g) => ({ key: g.key, label: g.label, platforms: g.platforms, accountIds: g.members })),
    metrics: rows.metrics,
    rates: rows.rates,
    baselines: rows.baselines,
    calibration: rows.calibration,
    contents: rows.contents.map((c) => ({ ...c, postId: CONTENT_POST_ID[c.id] ?? null })),
    refreshedAt: SYNC_AT,
    sync: SYNC,
  }
}
const INPUT: EngineInput = buildEngineInput(seedRows())

/* ── The web mock's buildAnalytics(), verbatim (reference for the differential test) ── */

const MOCK_PLATFORMS: Platform[] = ['tiktok', 'instagram', 'youtube', 'facebook']
const MOCK_ACCOUNTS = [
  { value: 'northwind.studio', share: { tiktok: 1, instagram: 0.62 } as Partial<Record<Platform, number>> },
  { value: 'northwind.shop', share: { instagram: 0.38 } as Partial<Record<Platform, number>> },
  { value: 'northwind-yt', share: { youtube: 1 } as Partial<Record<Platform, number>> },
  { value: 'northwind-fb', share: { facebook: 1 } as Partial<Record<Platform, number>> },
  { value: 'northwind.kids', share: { tiktok: 0 } as Partial<Record<Platform, number>> },
]

function mockBuildAnalytics(f: AnalyticsFilters): Omit<AnalyticsData, 'refreshedAt' | 'sync'> {
  const HISTORY = buildHistory()
  const END_MS = Date.parse(`${FIXTURE_DATA_END}T00:00:00Z`)
  const isoFromIndex = (i: number) => new Date(END_MS - (HISTORY_DAYS - 1 - i) * 86_400_000).toISOString().slice(0, 10)
  const indexFromIso = (iso: string) => HISTORY_DAYS - 1 - Math.round((END_MS - Date.parse(`${iso}T00:00:00Z`)) / 86_400_000)
  type Window = [number, number]
  const sumRange = (arr: number[], [s, e]: Window) => {
    let total = 0
    for (let i = Math.max(0, s); i <= e; i++) total += arr[i] ?? 0
    return total
  }
  const LAST_30: Window = [HISTORY_DAYS - 30, HISTORY_DAYS - 1]
  const platformRow = (p: Platform, w: Window, share: number): PlatformRow => {
    const s = HISTORY.series[p]
    const base = BASE[p]
    const vr = sumRange(s.views, w) / sumRange(s.views, LAST_30)
    const er = sumRange(s.engagements, w) / sumRange(s.engagements, LAST_30)
    const tr = sumRange(s.published, w) / sumRange(s.published, LAST_30)
    const likes = base.likes * er * share
    const comments = base.comments * er * share
    const shares = base.shares * er * share
    return {
      platform: p,
      views: base.views * vr * share,
      reach: base.reach === null ? null : base.reach * vr * share,
      likes,
      comments,
      shares,
      saves: base.saves === null ? null : base.saves * er * share,
      engagements: likes + comments + shares,
      engRate: base.engRate * (er / vr),
      posts: base.posts * tr * share,
    }
  }
  const RATE_CAL = (() => {
    const rows = MOCK_PLATFORMS.map((p) => platformRow(p, LAST_30, 1))
    const views = rows.reduce((a, r) => a + r.views, 0)
    return DESIGN_KPI.engRate / (rows.reduce((a, r) => a + r.views * r.engRate, 0) / views)
  })()
  const totals = (rows: PlatformRow[]) => {
    const sum = (k: 'views' | 'likes' | 'comments' | 'shares' | 'posts') => rows.reduce((a, r) => a + r[k], 0)
    const reachRows = rows.filter((r) => r.reach !== null)
    const views = sum('views')
    return {
      views,
      reach: reachRows.length ? reachRows.reduce((a, r) => a + (r.reach ?? 0), 0) : null,
      likes: sum('likes'),
      comments: sum('comments'),
      shares: sum('shares'),
      engRate: views ? (rows.reduce((a, r) => a + r.views * r.engRate, 0) / views) * RATE_CAL : 0,
      posts: sum('posts'),
    }
  }
  const PREV_CAL = (() => {
    const cur = totals(MOCK_PLATFORMS.map((p) => platformRow(p, LAST_30, 1)))
    const prev = totals(MOCK_PLATFORMS.map((p) => platformRow(p, [HISTORY_DAYS - 60, HISTORY_DAYS - 31], 1)))
    const k = (key: 'views' | 'reach' | 'likes' | 'comments' | 'shares', pct: number) => cur[key]! / (1 + pct / 100) / prev[key]!
    return {
      views: k('views', DESIGN_KPI.views),
      reach: k('reach', DESIGN_KPI.reach),
      likes: k('likes', DESIGN_KPI.likes),
      comments: k('comments', DESIGN_KPI.comments),
      shares: k('shares', DESIGN_KPI.shares),
      engRate: cur.engRate - DESIGN_KPI.engRatePt - prev.engRate,
      posts: DESIGN_KPI.prevPosts / prev.posts,
    }
  })()
  const pctDelta = (cur: number | null, prev: number | null, k: number) => (cur === null || prev === null || prev === 0 ? null : (cur / (prev * k) - 1) * 100)
  const shares = f.account === 'all' ? null : MOCK_ACCOUNTS.find((a) => a.value === f.account)?.share
  const visible = MOCK_PLATFORMS.filter((p) => (f.platform === 'all' || f.platform === p) && (shares ? (shares[p] ?? 0) > 0 : true)).map((p) => ({ platform: p, share: shares ? (shares[p] ?? 0) : 1 }))

  const start = Math.max(indexFromIso(f.from), HISTORY_DAYS - 90)
  const end = Math.min(indexFromIso(f.to), HISTORY_DAYS - 1)
  const days = end - start + 1
  const w: Window = [start, end]
  const prevW: Window = [start - days, start - 1]
  const platforms = visible.map((v) => v.platform)
  const accountData = f.account === 'all' ? true : (MOCK_ACCOUNTS.find((a) => a.value === f.account)?.share ?? {})
  const hasData = accountData === true || Object.values(accountData).some((s) => (s ?? 0) > 0)
  const base = { window: { from: isoFromIndex(start), to: isoFromIndex(end), days }, platforms }
  if (!hasData || platforms.length === 0) {
    const zero = { value: null, delta: null }
    return { ...base, empty: hasData ? 'no-match' : 'no-data', metrics: { views: zero, reach: zero, likes: zero, comments: zero, shares: zero, engRate: zero, posts: zero }, reachExcludes: [], daily: [], byPlatform: [], content: [] }
  }
  const rows = visible.map((v) => platformRow(v.platform, w, v.share))
  const cur = totals(rows)
  const prev = totals(visible.map((v) => platformRow(v.platform, prevW, v.share)))
  const daily: AnalyticsData['daily'] = []
  for (let i = start; i <= end; i++) {
    let views = 0
    let eng = 0
    let allViews = 0
    let allEng = 0
    const point: AnalyticsData['daily'][number] = { date: isoFromIndex(i), engagements: 0, rate: 0, published: 0, failed: 0 }
    for (const p of MOCK_PLATFORMS) {
      allViews += HISTORY.series[p].views[i]!
      allEng += HISTORY.series[p].engagements[i]!
    }
    for (const { platform: p, share } of visible) {
      const s = HISTORY.series[p]
      point[p] = Math.round(s.views[i]! * share)
      views += s.views[i]! * share
      eng += s.engagements[i]! * share
      point.published += s.published[i]! * share
      point.failed += s.failed[i]! * share
    }
    point.engagements = Math.round(eng)
    point.rate = Math.round(HISTORY.rate[i]! * (eng / views / (allEng / allViews)) * 100) / 100
    point.published = Math.round(point.published)
    point.failed = Math.round(point.failed)
    daily.push(point)
  }
  const content: ContentRow[] = []
  for (const post of CONTENT) {
    if (post.publishedAt < base.window.from || post.publishedAt > base.window.to) continue
    const targets = post.targets.filter((t) => platforms.includes(t.platform) && (f.account === 'all' || t.account === f.account))
    if (!targets.length) continue
    const weight = targets.reduce((a, t) => a + t.weight, 0)
    content.push({
      id: post.id,
      title: post.title,
      tone: post.tone,
      publishedAt: post.publishedAt,
      platforms: targets.map((t) => t.platform),
      views: Math.round(post.views * weight),
      engRate: post.engRate,
      likes: Math.round(post.likes * weight),
      comments: Math.round(post.comments * weight),
      shares: post.shares === null ? null : Math.round(post.shares * weight),
    })
  }
  return {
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
  }
}

/* ── The web formatters (features/analytics/format.ts) ─────────────── */

const MINUS = '−'
const compact = (n: number) => (n >= 999_500 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 99_950 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(Math.round(n)))
const kWhole = (n: number) => (n >= 999_500 ? `${(n / 1_000_000).toFixed(2)}M` : `${Math.round(n / 1000)}K`)
const kOne = (n: number) => `${(n / 1000).toFixed(1)}K`
const percent = (n: number) => `${n.toFixed(1)}%`
const signedPct = (n: number) => `${n >= 0 ? '+' : MINUS}${Math.abs(n).toFixed(1)}%`
const signedPt = (n: number) => `${n >= 0 ? '+' : MINUS}${Math.abs(n).toFixed(1)} pt`
const signedInt = (n: number) => `${n >= 0 ? '+' : MINUS}${Math.abs(n)}`
const trendOf = (n: number | null, digits = 1) => {
  if (n === null) return 'neutral'
  const r = Number(n.toFixed(digits))
  return r > 0 ? 'up' : r < 0 ? 'down' : 'neutral'
}

type Shown = Omit<AnalyticsData, 'refreshedAt' | 'sync'>

/** Every figure the Analytics page renders for a response, as displayed strings (plus the chart values). */
function displayed(d: Shown) {
  const m = d.metrics
  const pct = (x: number | null) => (x === null ? '—' : signedPct(x))
  return {
    empty: d.empty,
    window: d.window,
    platforms: d.platforms,
    reachExcludes: d.reachExcludes,
    kpis: d.empty
      ? []
      : [
          `Views ${compact(m.views.value ?? 0)} ${pct(m.views.delta)} ${trendOf(m.views.delta)}`,
          m.reach.value === null ? 'Reach N/A —' : `Reach ${compact(m.reach.value)} ${pct(m.reach.delta)} ${trendOf(m.reach.delta)}`,
          `Likes ${compact(m.likes.value ?? 0)} ${pct(m.likes.delta)} ${trendOf(m.likes.delta)}`,
          `Comments ${compact(m.comments.value ?? 0)} ${pct(m.comments.delta)} ${trendOf(m.comments.delta)}`,
          `Shares ${compact(m.shares.value ?? 0)} ${pct(m.shares.delta)} ${trendOf(m.shares.delta)}`,
          `Eng. rate ${percent(m.engRate.value ?? 0)} ${signedPt(m.engRate.delta ?? 0)} ${trendOf(m.engRate.delta)}`,
          `Published ${m.posts.value ?? 0} ${signedInt(m.posts.delta ?? 0)} ${trendOf(m.posts.delta, 0)}`,
        ],
    byPlatform: d.byPlatform.map(
      (r) =>
        `${r.platform} ${kWhole(r.views)} ${r.reach === null ? 'N/A' : kWhole(r.reach)} ${kOne(r.likes)} ${kOne(r.comments)} ${kOne(r.shares)} ${r.saves === null ? 'N/A' : kOne(r.saves)} ${compact(r.engagements)} ${percent(r.engRate)} ${Math.round(r.posts)}`,
    ),
    daily: d.daily,
    content: d.content.map((c) => `${c.id} ${c.title} ${c.publishedAt} ${c.platforms.join('+')} ${compact(c.views)} ${percent(c.engRate)} ${compact(c.likes)} ${compact(c.comments)} ${c.shares === null ? 'N/A' : compact(c.shares)}`),
  }
}

const filters = (o: Partial<AnalyticsFilters> & { days?: number } = {}): AnalyticsFilters => {
  const to = o.to ?? FIXTURE_DATA_END
  return { from: o.from ?? addDaysIso(to, -((o.days ?? 30) - 1)), to, platform: o.platform ?? 'all', account: o.account ?? 'all' }
}
const view = (f: AnalyticsFilters) => displayed(computeAnalytics(INPUT, f).data)

/* ── Tests ─────────────────────────────────────────────────────────── */

describe('AnalyticsEngine — seeded figures (DESIGN §9.7)', () => {
  it('default view (30d, all platforms, all accounts) matches Figma', () => {
    const d = view(filters())
    expect(d.window).toEqual({ from: '2025-10-23', to: '2025-11-21', days: 30 })
    expect(d.platforms).toEqual(['tiktok', 'instagram', 'youtube', 'facebook'])
    expect(d.reachExcludes).toEqual(['tiktok'])
    expect(d.kpis).toEqual(['Views 1.28M +12.4% up', 'Reach 842K +6.2% up', 'Likes 64.2K +9.8% up', 'Comments 5.9K −3.1% down', 'Shares 7.1K +15.0% up', 'Eng. rate 6.8% +0.4 pt up', 'Published 148 +18 up'])
    expect(d.byPlatform).toEqual([
      'tiktok 612K N/A 31.8K 2.4K 4.2K 3.9K 38.4K 7.9% 52',
      'instagram 384K 402K 21.6K 2.1K 1.9K 5.2K 25.6K 6.4% 46',
      'youtube 198K 286K 7.9K 1.1K 0.7K N/A 9.7K 5.1% 24',
      'facebook 86K 154K 2.9K 0.3K 0.3K N/A 3.5K 3.2% 26',
    ])
    expect(d.daily).toHaveLength(30)
    expect(d.daily[0]).toEqual({ date: '2025-10-23', engagements: 2630, rate: 6.99, published: 4, failed: 0, tiktok: 18050, instagram: 12040, youtube: 7370, facebook: 2980 })
    expect(d.daily[29]).toEqual({ date: '2025-11-21', engagements: 3550, rate: 8.27, published: 6, failed: 0, tiktok: 30600, instagram: 18520, youtube: 13360, facebook: 4020 })
    expect(d.daily.reduce((a, p) => a + p.published, 0)).toBe(165)
    expect(d.daily.filter((p) => p.failed).map((p) => p.date)).toEqual(['2025-10-26', '2025-11-07', '2025-11-14'])
    expect(d.content.map((c) => c.split(' ')[0])).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'c11', 'c12'])
    expect(d.content[0]).toBe('c1 Morning routine with Lena 2025-11-21 tiktok+instagram 218K 9.4% 14.2K 1.1K 2.3K')
    expect(d.content[1]).toBe('c2 Studio tour — 60s cut 2025-11-14 youtube+facebook+tiktok 164K 6.1% 7.8K 612 1.4K')
  })

  it('7d, 90d and custom Nov 1–21', () => {
    expect(view(filters({ days: 7 })).kpis).toEqual(['Views 351K +3.8% up', 'Reach 240K +8.8% up', 'Likes 16.0K −10.1% down', 'Comments 1.5K −19.1% down', 'Shares 1.8K −7.0% down', 'Eng. rate 6.1% −0.5 pt down', 'Published 39 +1 up'])
    const d90 = view(filters({ days: 90 }))
    expect(d90.window).toEqual({ from: '2025-08-24', to: '2025-11-21', days: 90 })
    expect(d90.kpis).toEqual(['Views 3.54M +13.5% up', 'Reach 2.32M +6.5% up', 'Likes 176K +9.5% up', 'Comments 16.1K −3.4% down', 'Shares 19.4K +14.8% up', 'Eng. rate 6.7% +0.3 pt up', 'Published 409 +24 up'])
    expect(d90.content).toHaveLength(17)
    const custom = view(filters({ from: '2025-11-01', to: '2025-11-21' }))
    expect(custom.window).toEqual({ from: '2025-11-01', to: '2025-11-21', days: 21 })
    expect(custom.kpis).toEqual(['Views 967K +25.0% up', 'Reach 647K +22.1% up', 'Likes 46.6K +11.5% up', 'Comments 4.3K −0.8% down', 'Shares 5.1K +16.0% up', 'Eng. rate 6.5% −0.2 pt down', 'Published 110 +19 up'])
    expect(custom.content.map((c) => c.split(' ')[0])).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c12'])
  })

  it('each platform', () => {
    const tt = view(filters({ platform: 'tiktok' }))
    expect(tt.kpis).toEqual(['Views 612K +12.4% up', 'Reach N/A —', 'Likes 31.8K +10.1% up', 'Comments 2.4K −2.8% down', 'Shares 4.2K +15.3% up', 'Eng. rate 8.0% +0.4 pt up', 'Published 52 +11 up'])
    expect(tt.content[0]).toBe('c1 Morning routine with Lena 2025-11-21 tiktok 135K 9.4% 8.8K 682 1.4K')
    expect(view(filters({ platform: 'instagram' })).kpis).toEqual(['Views 384K +12.4% up', 'Reach 402K +6.2% up', 'Likes 21.6K +9.8% up', 'Comments 2.1K −3.1% down', 'Shares 1.9K +14.9% up', 'Eng. rate 6.5% +0.4 pt up', 'Published 46 +0 neutral'])
    expect(view(filters({ platform: 'youtube' })).kpis).toEqual(['Views 198K +12.4% up', 'Reach 286K +6.2% up', 'Likes 7.9K +9.1% up', 'Comments 1.1K −3.7% down', 'Shares 700 +14.2% up', 'Eng. rate 5.2% +0.3 pt up', 'Published 24 −2 down'])
    expect(view(filters({ platform: 'facebook' })).kpis).toEqual(['Views 86.0K +12.4% up', 'Reach 154K +6.2% up', 'Likes 2.9K +8.8% up', 'Comments 300 −3.9% down', 'Shares 300 +13.9% up', 'Eng. rate 3.2% +0.3 pt up', 'Published 26 +9 up'])
  })

  it('each account group, no-data and no-match', () => {
    const studio = view(filters({ account: 'northwind.studio' }))
    expect(studio.platforms).toEqual(['tiktok', 'instagram'])
    expect(studio.kpis).toEqual(['Views 850K +12.4% up', 'Reach 249K +6.2% up', 'Likes 45.2K +10.0% up', 'Comments 3.7K −2.9% down', 'Shares 5.4K +15.2% up', 'Eng. rate 7.6% +0.4 pt up', 'Published 81 +12 up'])
    expect(studio.byPlatform[1]).toBe('instagram 238K 249K 13.4K 1.3K 1.2K 3.2K 15.9K 6.4% 29')
    expect(view(filters({ account: 'northwind.shop' })).kpis).toEqual(['Views 146K +12.4% up', 'Reach 153K +6.2% up', 'Likes 8.2K +9.8% up', 'Comments 798 −3.1% down', 'Shares 722 +14.9% up', 'Eng. rate 6.5% +0.4 pt up', 'Published 17 −1 down'])
    expect(view(filters({ account: 'northwind-yt' })).kpis[0]).toBe('Views 198K +12.4% up')
    expect(view(filters({ account: 'northwind-fb' })).content.map((c) => c.split(' ')[0])).toEqual(['c2', 'c6', 'c8', 'c12'])
    const kids = view(filters({ account: 'northwind.kids' }))
    expect(kids.empty).toBe('no-data')
    expect(kids.platforms).toEqual([])
    const noMatch = view(filters({ account: 'northwind-yt', platform: 'tiktok' }))
    expect(noMatch.empty).toBe('no-match')
    expect(noMatch.kpis).toEqual([])
  })

  it('unknown account filter → 400', () => {
    expect(() => computeAnalytics(INPUT, filters({ account: 'nope' }))).toThrowError('Unknown account filter.')
  })

  it('Overview extras: total engagement 86.3K +8.1 %, per-platform views +12 %', () => {
    const r = computeAnalytics(INPUT, filters())
    expect(compact(r.engagement.value!)).toBe('86.3K')
    expect(signedPct(r.engagement.delta!)).toBe('+8.1%')
    expect(Object.entries(r.platformViewsDelta).map(([p, v]) => `${p} ${Math.round(v!)}`)).toEqual(['tiktok 12', 'instagram 12', 'youtube 12', 'facebook 12'])
  })
})

describe('AnalyticsEngine — differential against the web mock', () => {
  const ranges: { from?: string; to?: string; days?: number }[] = [
    { days: 7 },
    { days: 30 },
    { days: 90 },
    { days: 1 },
    { from: '2025-11-01', to: '2025-11-21' },
    { from: '2025-08-24', to: '2025-08-24' },
    { from: '2025-09-01', to: '2025-10-15' },
    { from: '2025-10-01', to: '2025-10-31' },
    { from: '2025-11-10', to: '2025-11-16' },
    { from: '2025-08-24', to: '2025-11-20' },
  ]
  const platforms: AnalyticsFilters['platform'][] = ['all', 'tiktok', 'instagram', 'youtube', 'facebook']
  const accounts = ['all', 'northwind.studio', 'northwind.shop', 'northwind-yt', 'northwind-fb', 'northwind.kids']
  const cases = ranges.flatMap((r) => platforms.flatMap((platform) => accounts.map((account) => filters({ ...r, platform, account }))))

  it(`every displayed figure equals the mock for ${cases.length} filter combinations`, () => {
    const mismatches: string[] = []
    for (const f of cases) {
      const got = displayed(computeAnalytics(INPUT, f).data)
      const want = displayed(mockBuildAnalytics(f))
      try {
        expect(got).toEqual(want)
      } catch {
        mismatches.push(JSON.stringify(f))
      }
    }
    expect(mismatches).toEqual([])
  })
})

describe('AnalyticsEngine — live rows (no baseline, no calibration)', () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`)
  const live: EngineRows = {
    dataEnd: '2025-11-21',
    accounts: [
      { id: 'acc_a', platform: 'tiktok' },
      { id: 'acc_b', platform: 'instagram' },
    ],
    groups: [{ key: 'brand', label: '@brand', platforms: ['tiktok'], accountIds: ['acc_a'] }],
    metrics: [
      { accountId: 'acc_a', date: day('2025-11-20'), views: 1000, engagements: 100, published: 1, failed: 0, likes: 80, comments: 10, shares: 10, saves: null, reach: null },
      { accountId: 'acc_a', date: day('2025-11-21'), views: 3000, engagements: 300, published: 2, failed: 1, likes: 240, comments: 30, shares: 30, saves: 5, reach: null },
      { accountId: 'acc_a', date: day('2025-10-21'), views: 2000, engagements: 100, published: 1, failed: 0, likes: 90, comments: 5, shares: 5, saves: null, reach: null },
      { accountId: 'acc_b', date: day('2025-11-21'), views: 500, engagements: 25, published: 1, failed: 0, likes: 20, comments: 5, shares: 0, saves: 3, reach: 800 },
    ],
    rates: [],
    baselines: [],
    calibration: null,
    contents: [
      { id: 'x1', postId: 'post_1', title: 'Launch', tone: 'ocean', publishedOn: day('2025-11-21'), views: 3000, engRate: 10, likes: 240, comments: 30, shares: 30, targets: [{ position: 0, platform: 'tiktok', accountId: 'acc_a', weight: 1 }] },
      { id: 'x2', postId: 'post_1', title: 'Launch', tone: 'ocean', publishedOn: day('2025-11-21'), views: 500, engRate: 6, likes: 20, comments: 5, shares: null, targets: [{ position: 0, platform: 'instagram', accountId: 'acc_b', weight: 1 }] },
    ],
    refreshedAt: 0,
    sync: SYNC,
  }
  const input = buildEngineInput(live)

  it('sums the synced columns and uses identity calibration', () => {
    const r = computeAnalytics(input, filters())
    expect(r.data.platforms).toEqual(['tiktok', 'instagram'])
    expect(r.data.byPlatform[0]).toMatchObject({ platform: 'tiktok', views: 4000, reach: null, likes: 320, comments: 40, shares: 40, saves: 5, engagements: 400, engRate: 10, posts: 3 })
    expect(r.data.byPlatform[1]).toMatchObject({ platform: 'instagram', views: 500, reach: 800, saves: 3, engRate: 5, posts: 1 })
    expect(r.data.metrics.views).toEqual({ value: 4500, delta: ((4500 / 2000) - 1) * 100 })
    expect(r.data.metrics.posts).toEqual({ value: 4, delta: 3 })
    expect(r.data.reachExcludes).toEqual(['tiktok'])
    const last = r.data.daily.at(-1)!
    expect(last).toMatchObject({ date: '2025-11-21', tiktok: 3000, instagram: 500, engagements: 325, published: 3, failed: 1 })
    expect(last.rate).toBeCloseTo((325 / 3500) * 100, 2)
  })

  it('merges content rows of the same Relay post', () => {
    const r = computeAnalytics(input, filters())
    expect(r.data.content).toEqual([{ id: 'x1', title: 'Launch', tone: 'ocean', publishedAt: '2025-11-21', platforms: ['tiktok', 'instagram'], views: 3500, engRate: 9.4, likes: 260, comments: 35, shares: 30 }])
    expect(computeAnalytics(input, filters({ account: 'brand' })).data.content).toEqual([{ id: 'x1', title: 'Launch', tone: 'ocean', publishedAt: '2025-11-21', platforms: ['tiktok'], views: 3000, engRate: 10, likes: 240, comments: 30, shares: 30 }])
  })

  it('a workspace without metric rows is no-data', () => {
    const empty = buildEngineInput({ ...live, metrics: [], contents: [] })
    expect(computeAnalytics(empty, filters()).data.empty).toBe('no-data')
  })
})
