import type { Platform, ThumbnailTone } from '@smm/shared'
import { mulberry32 } from './rng.js'

/**
 * Analytics seed data, ported verbatim from the web mock (`apps/web/src/features/analytics/api.ts`, DESIGN §9.5):
 * the Figma month (`VIEWS_K`, `ENGAGEMENTS_K`, `RATE`, `PUBLISHED`, `FAILED`), the platform totals (`BASE`), the KPI
 * calibration (`DESIGN_KPI`), `buildHistory()` with the same RNG call order, and the 17 content rows (`POSTS`).
 * Pure data: `seed/analytics.ts` writes it, the engine unit test reads it without a database.
 */

/** Platform order of the mock. `buildHistory()` draws random numbers per platform in THIS order. */
export const FIXTURE_PLATFORMS: Platform[] = ['tiktok', 'instagram', 'youtube', 'facebook']

export const HISTORY_DAYS = 180
/** Last complete day of data in the seed (= the Figma "today", Fri Nov 21 2025). */
export const FIXTURE_DATA_END = '2025-11-21'

/** Daily views (thousands), Oct 23 – Nov 21 — the curves drawn in Figma "Views over time". */
const VIEWS_K: Record<Platform, number[]> = {
  tiktok: [18.05, 18.95, 19.01, 20.59, 23.29, 23.96, 21.82, 19.23, 18.76, 19.7, 19.43, 17.58, 17.02, 19.42, 23.07, 25.16, 25.39, 26.28, 29.03, 31.54, 31.06, 28.53, 26.98, 27.47, 27.86, 26.38, 24.32, 24.82, 27.93, 30.6],
  instagram: [12.04, 10.38, 10.94, 11.92, 13.63, 11.46, 9.68, 8.72, 9.93, 10.23, 10.46, 10.0, 12.46, 15.21, 15.83, 16.75, 14.23, 17.04, 17.65, 18.47, 14.56, 12.46, 13.61, 14.17, 15.39, 13.74, 14.1, 16.81, 18.89, 18.52],
  youtube: [7.37, 7.16, 7.43, 7.47, 6.44, 5.32, 4.97, 5.43, 6.51, 7.36, 6.93, 7.75, 9.46, 11.56, 10.91, 9.79, 10.36, 10.3, 11.31, 8.68, 9.17, 8.28, 9.1, 9.62, 9.8, 9.9, 10.66, 13.39, 13.87, 13.36],
  facebook: [2.98, 2.83, 2.94, 2.69, 2.12, 1.98, 2.59, 3.39, 3.71, 3.61, 3.82, 4.48, 4.91, 4.52, 3.78, 3.38, 3.41, 3.37, 2.84, 2.26, 2.4, 3.1, 3.69, 3.78, 3.78, 4.24, 4.98, 5.12, 4.57, 4.02],
}
/** Daily engagements (thousands) and engagement rate (%) — Figma "Engagement over time". */
const ENGAGEMENTS_K = [2.63, 2.6, 2.59, 2.77, 2.97, 2.82, 2.43, 2.17, 2.2, 2.32, 2.24, 2.07, 2.18, 2.6, 3.02, 3.12, 3.1, 3.22, 3.5, 3.6, 3.33, 2.96, 2.84, 2.94, 2.93, 2.72, 2.6, 2.85, 3.3, 3.55]
const RATE = [6.99, 6.56, 6.64, 6.64, 6.17, 5.44, 5.2, 5.67, 6.21, 6.33, 6.29, 6.72, 7.57, 8.08, 7.88, 7.42, 7.34, 7.5, 7.3, 6.52, 5.94, 5.98, 6.49, 6.72, 6.64, 6.72, 7.5, 8.31, 8.54, 8.27]
/** Targets published / failed per day — Figma "Publishing frequency". */
const PUBLISHED = [4, 6, 3, 8, 5, 2, 1, 7, 6, 9, 5, 4, 2, 3, 8, 7, 6, 10, 5, 3, 2, 6, 9, 7, 8, 4, 3, 5, 11, 6]
const FAILED: Record<number, Platform> = { 3: 'tiktok', 15: 'youtube', 22: 'facebook' }

export type BaseRow = { views: number; reach: number | null; likes: number; comments: number; shares: number; saves: number | null; engRate: number; posts: number }

/** Last-30-day totals per platform — Figma "Platform comparison". Other windows scale from the daily series. */
export const BASE: Record<Platform, BaseRow> = {
  tiktok: { views: 612_000, reach: null, likes: 31_800, comments: 2_400, shares: 4_200, saves: 3_900, engRate: 7.9, posts: 52 },
  instagram: { views: 384_000, reach: 402_000, likes: 21_600, comments: 2_100, shares: 1_900, saves: 5_200, engRate: 6.4, posts: 46 },
  youtube: { views: 198_000, reach: 286_000, likes: 7_900, comments: 1_100, shares: 700, saves: null, engRate: 5.1, posts: 24 },
  facebook: { views: 86_000, reach: 154_000, likes: 2_900, comments: 300, shares: 300, saves: null, engRate: 3.2, posts: 26 },
}
/** Workspace-level KPI row for the default view (30d, all) — Figma "Metrics". */
export const DESIGN_KPI = { views: 12.4, reach: 6.2, likes: 9.8, comments: -3.1, shares: 15.0, engRatePt: 0.4, engRate: 6.8, prevPosts: 130 }
/** Overview "Total engagement" period-over-period change (+8.1 %), DESIGN §5.3 / §9.5. */
export const ENGAGEMENT_CAL = 8.1

export type Series = { views: number[]; engagements: number[]; published: number[]; failed: number[] }

/** 180 days per platform: the Figma month at the end, seeded history before it (prev. 30 days ≈ −11% views). */
export function buildHistory() {
  const rand = mulberry32(20261121)
  const lead = HISTORY_DAYS - 30
  const series = {} as Record<Platform, Series>
  const baseRate: Record<Platform, number> = { tiktok: 0.079, instagram: 0.064, youtube: 0.051, facebook: 0.032 }
  const postWeight: Record<Platform, number> = { tiktok: 52, instagram: 46, youtube: 24, facebook: 26 }

  for (const p of FIXTURE_PLATFORMS) {
    const recent = VIEWS_K[p].map((v) => v * 1000)
    const mean = recent.reduce((a, b) => a + b, 0) / recent.length
    const phase = rand() * Math.PI * 2
    const views: number[] = []
    for (let i = 0; i < lead; i++) {
      const monthsBack = (lead - i) / 30
      const level = (mean / 1.124) * Math.pow(0.965, monthsBack - 1)
      const wave = 0.12 * Math.sin(i / 4.3 + phase) + 0.07 * Math.sin(i / 1.7 + phase * 2)
      views.push(level * (1 + wave + (rand() - 0.5) * 0.12))
    }
    // Calibrate the 30 days before the Figma month to exactly −11.03% (→ +12.4% growth).
    const prevSum = views.slice(lead - 30).reduce((a, b) => a + b, 0)
    const k = recent.reduce((a, b) => a + b, 0) / 1.124 / prevSum
    for (let i = lead - 30; i < lead; i++) views[i]! *= k
    series[p] = { views: [...views, ...recent], engagements: [], published: Array.from({ length: HISTORY_DAYS }, () => 0), failed: Array.from({ length: HISTORY_DAYS }, () => 0) }
  }

  // Engagements: split the Figma total by views × platform rate; history keeps the same blend.
  for (let i = 0; i < HISTORY_DAYS; i++) {
    const weighted = FIXTURE_PLATFORMS.map((p) => series[p].views[i]! * baseRate[p])
    const sum = weighted.reduce((a, b) => a + b, 0)
    const total = i >= lead ? ENGAGEMENTS_K[i - lead]! * 1000 : sum * 0.83 * (1 + (rand() - 0.5) * 0.1)
    FIXTURE_PLATFORMS.forEach((p, j) => series[p].engagements.push((total * weighted[j]!) / sum))
  }

  // Published targets: Figma bars at the end, Poisson-ish history before.
  const totalWeight = FIXTURE_PLATFORMS.reduce((a, p) => a + postWeight[p], 0)
  const pick = (): Platform => {
    let r = rand() * totalWeight
    for (const p of FIXTURE_PLATFORMS) if ((r -= postWeight[p]) < 0) return p
    return 'tiktok'
  }
  for (let i = 0; i < HISTORY_DAYS; i++) {
    const count = i >= lead ? PUBLISHED[i - lead]! : Math.max(0, Math.round(4.8 + (rand() - 0.5) * 7))
    for (let n = 0; n < count; n++) series[pick()].published[i]!++
    const failedOn = i >= lead ? FAILED[i - lead] : rand() < 0.07 ? pick() : undefined
    if (failedOn) series[failedOn].failed[i]!++
  }

  const rate = Array.from({ length: HISTORY_DAYS }, (_, i) => (i >= lead ? RATE[i - lead]! : 6.4 * (1 + 0.08 * Math.sin(i / 3.1) + (rand() - 0.5) * 0.08)))
  return { series, rate }
}

/** Per-account split of each platform series (audience share), DESIGN §9.5. */
export const ACCOUNT_SPLIT: Record<Platform, { accountId: string; share: number }[]> = {
  tiktok: [{ accountId: 'acc_tt_studio', share: 1 }],
  instagram: [
    { accountId: 'acc_ig_studio', share: 0.62 },
    { accountId: 'acc_ig_shop', share: 0.38 },
  ],
  youtube: [{ accountId: 'acc_yt_studio', share: 1 }],
  facebook: [{ accountId: 'acc_fb_studio', share: 1 }],
}

/** Content target `{platform, account key}` → posting account (DESIGN §9.5). */
export function contentTargetAccount(platform: Platform, account: string): string {
  if (account === 'northwind.studio') return platform === 'tiktok' ? 'acc_tt_studio' : 'acc_ig_studio'
  if (account === 'northwind.shop') return 'acc_ig_shop'
  if (account === 'northwind-yt') return 'acc_yt_studio'
  if (account === 'northwind-fb') return 'acc_fb_studio'
  throw new Error(`No account for content target ${platform}/${account}`)
}

export type FixtureContent = {
  id: string
  title: string
  tone: ThumbnailTone
  publishedAt: string
  views: number
  engRate: number
  likes: number
  comments: number
  shares: number | null
  /** Per target: platform, posting account (group key) and its share of the post's totals. */
  targets: { platform: Platform; account: string; weight: number }[]
}

export const CONTENT: FixtureContent[] = [
  { id: 'c1', title: 'Morning routine with Lena', tone: 'forest', publishedAt: '2025-11-21', views: 218_000, engRate: 9.4, likes: 14_200, comments: 1_100, shares: 2_300, targets: [{ platform: 'tiktok', account: 'northwind.studio', weight: 0.62 }, { platform: 'instagram', account: 'northwind.studio', weight: 0.38 }] },
  { id: 'c2', title: 'Studio tour — 60s cut', tone: 'ocean', publishedAt: '2025-11-14', views: 164_000, engRate: 6.1, likes: 7_800, comments: 612, shares: 1_400, targets: [{ platform: 'youtube', account: 'northwind-yt', weight: 0.48 }, { platform: 'facebook', account: 'northwind-fb', weight: 0.17 }, { platform: 'tiktok', account: 'northwind.studio', weight: 0.35 }] },
  { id: 'c3', title: 'Fabric care tips #2', tone: 'sand', publishedAt: '2025-11-09', views: 131_000, engRate: 8.8, likes: 9_600, comments: 804, shares: 1_100, targets: [{ platform: 'tiktok', account: 'northwind.studio', weight: 1 }] },
  { id: 'c4', title: 'Night shoot BTS', tone: 'night', publishedAt: '2025-11-06', views: 92_400, engRate: 7.2, likes: 5_900, comments: 422, shares: 688, targets: [{ platform: 'instagram', account: 'northwind.studio', weight: 1 }] },
  { id: 'c5', title: 'Q&A with the founders', tone: 'slate', publishedAt: '2025-11-03', views: 61_000, engRate: 4.9, likes: 2_400, comments: 538, shares: null, targets: [{ platform: 'youtube', account: 'northwind-yt', weight: 1 }] },
  { id: 'c6', title: 'Store opening recap', tone: 'studio', publishedAt: '2025-11-18', views: 48_200, engRate: 5.6, likes: 2_100, comments: 190, shares: 240, targets: [{ platform: 'facebook', account: 'northwind-fb', weight: 0.55 }, { platform: 'instagram', account: 'northwind.shop', weight: 0.45 }] },
  { id: 'c7', title: 'Spring drop teaser', tone: 'sunset', publishedAt: '2025-11-19', views: 44_700, engRate: 8.1, likes: 3_100, comments: 260, shares: 410, targets: [{ platform: 'tiktok', account: 'northwind.studio', weight: 1 }] },
  { id: 'c8', title: 'Packaging unboxing', tone: 'berry', publishedAt: '2025-11-12', views: 39_500, engRate: 6.7, likes: 2_200, comments: 175, shares: 160, targets: [{ platform: 'instagram', account: 'northwind.shop', weight: 0.7 }, { platform: 'facebook', account: 'northwind-fb', weight: 0.3 }] },
  { id: 'c9', title: 'Behind the seams ep. 3', tone: 'slate', publishedAt: '2025-10-30', views: 33_100, engRate: 4.4, likes: 1_200, comments: 140, shares: null, targets: [{ platform: 'youtube', account: 'northwind-yt', weight: 1 }] },
  { id: 'c10', title: 'Autumn lookbook teaser', tone: 'sunset', publishedAt: '2025-10-26', views: 28_400, engRate: 7.4, likes: 1_800, comments: 120, shares: 190, targets: [{ platform: 'instagram', account: 'northwind.studio', weight: 0.6 }, { platform: 'tiktok', account: 'northwind.studio', weight: 0.4 }] },
  { id: 'c11', title: 'Fabric care tips #1', tone: 'sand', publishedAt: '2025-10-24', views: 21_900, engRate: 8.3, likes: 1_500, comments: 98, shares: 150, targets: [{ platform: 'tiktok', account: 'northwind.studio', weight: 1 }] },
  { id: 'c12', title: 'Holiday hours update', tone: 'ocean', publishedAt: '2025-11-16', views: 12_600, engRate: 3.1, likes: 310, comments: 42, shares: 35, targets: [{ platform: 'facebook', account: 'northwind-fb', weight: 1 }] },
  { id: 'c13', title: 'Summer sale wrap-up', tone: 'sand', publishedAt: '2025-10-12', views: 142_000, engRate: 7.6, likes: 8_900, comments: 640, shares: 1_300, targets: [{ platform: 'tiktok', account: 'northwind.studio', weight: 0.7 }, { platform: 'instagram', account: 'northwind.shop', weight: 0.3 }] },
  { id: 'c14', title: 'Back-to-school edit', tone: 'forest', publishedAt: '2025-09-05', views: 96_500, engRate: 8.0, likes: 6_400, comments: 410, shares: 880, targets: [{ platform: 'tiktok', account: 'northwind.studio', weight: 0.6 }, { platform: 'instagram', account: 'northwind.studio', weight: 0.4 }] },
  { id: 'c15', title: 'Behind the seams ep. 2', tone: 'night', publishedAt: '2025-10-02', views: 74_200, engRate: 4.8, likes: 2_600, comments: 310, shares: null, targets: [{ platform: 'youtube', account: 'northwind-yt', weight: 1 }] },
  { id: 'c16', title: 'Studio playlist vol. 1', tone: 'berry', publishedAt: '2025-09-18', views: 58_800, engRate: 6.2, likes: 3_100, comments: 220, shares: 420, targets: [{ platform: 'instagram', account: 'northwind.studio', weight: 1 }] },
  { id: 'c17', title: 'Meet the makers', tone: 'studio', publishedAt: '2025-08-28', views: 41_000, engRate: 3.9, likes: 1_200, comments: 160, shares: 120, targets: [{ platform: 'facebook', account: 'northwind-fb', weight: 0.6 }, { platform: 'youtube', account: 'northwind-yt', weight: 0.4 }] },
]

/** The Relay post a content row was published through (only c1 in the seed). */
export const CONTENT_POST_ID: Record<string, string> = { c1: 'post_morning' }

/** "Best times from your analytics" (workspace time zone), DESIGN §9.5. */
export const BEST_TIME_SLOTS = [
  { date: '2025-11-27', minutes: 18 * 60, label: 'Thu 6:00 PM' },
  { date: '2025-11-28', minutes: 12 * 60 + 30, label: 'Fri 12:30 PM' },
  { date: '2025-11-29', minutes: 10 * 60, label: 'Sat 10:00 AM' },
]

/* ── Rows as stored (shared by the seed and the engine unit test) ──── */

const DAY_MS = 86_400_000
const END_MS = Date.parse(`${FIXTURE_DATA_END}T00:00:00Z`)
/** Day index (0 = 179 days before `FIXTURE_DATA_END`) → `YYYY-MM-DD`. */
export const fixtureIsoFromIndex = (i: number) => new Date(END_MS - (HISTORY_DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10)
const utcDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

export type FixtureRows = {
  metrics: { accountId: string; date: Date; platform: Platform; views: number; engagements: number; published: number; failed: number }[]
  rates: { date: Date; rate: number }[]
  baselines: { accountId: string; platform: Platform; periodEnd: Date; periodDays: number; views: number; reach: number | null; likes: number; comments: number; shares: number; saves: number | null; engRate: number; posts: number }[]
  calibration: { views: number; reach: number; likes: number; comments: number; shares: number; engagement: number; engRatePt: number; engRate: number; prevPosts: number }
  contents: { id: string; title: string; tone: ThumbnailTone; publishedOn: Date; views: number; engRate: number; likes: number; comments: number; shares: number | null; targets: { position: number; platform: Platform; accountId: string; weight: number }[] }[]
}

/**
 * The analytics rows exactly as `seedAnalytics` stores them: each platform series split per account by audience
 * share (so Σ accounts = the mock series × share, to within 1 ulp), baselines = BASE × share, the workspace rate
 * series, the calibration and the content rows with their account-resolved targets.
 */
export function fixtureRows(): FixtureRows {
  const history = buildHistory()
  const metrics: FixtureRows['metrics'] = []
  const baselines: FixtureRows['baselines'] = []
  for (const p of FIXTURE_PLATFORMS) {
    const s = history.series[p]
    for (const { accountId, share } of ACCOUNT_SPLIT[p]) {
      for (let i = 0; i < HISTORY_DAYS; i++) {
        metrics.push({
          accountId,
          date: utcDate(fixtureIsoFromIndex(i)),
          platform: p,
          views: s.views[i]! * share,
          engagements: s.engagements[i]! * share,
          published: s.published[i]! * share,
          failed: s.failed[i]! * share,
        })
      }
      const b = BASE[p]
      baselines.push({
        accountId,
        platform: p,
        periodEnd: utcDate(FIXTURE_DATA_END),
        periodDays: 30,
        views: b.views * share,
        reach: b.reach === null ? null : b.reach * share,
        likes: b.likes * share,
        comments: b.comments * share,
        shares: b.shares * share,
        saves: b.saves === null ? null : b.saves * share,
        engRate: b.engRate,
        posts: b.posts * share,
      })
    }
  }
  return {
    metrics,
    rates: history.rate.map((rate, i) => ({ date: utcDate(fixtureIsoFromIndex(i)), rate })),
    baselines,
    calibration: { ...DESIGN_KPI, engagement: ENGAGEMENT_CAL },
    contents: CONTENT.map((c) => ({
      id: c.id,
      title: c.title,
      tone: c.tone,
      publishedOn: utcDate(c.publishedAt),
      views: c.views,
      engRate: c.engRate,
      likes: c.likes,
      comments: c.comments,
      shares: c.shares,
      targets: c.targets.map((t, position) => ({ position, platform: t.platform, accountId: contentTargetAccount(t.platform, t.account), weight: t.weight })),
    })),
  }
}
