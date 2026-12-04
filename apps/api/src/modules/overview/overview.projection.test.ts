import { jobError, type Platform } from '@smm/shared'
import type { AnalyticsData } from '@smm/shared/analytics'
import { describe, expect, it } from 'vitest'
import type { AnalyticsComputation } from '../analytics/analytics.engine.js'
import {
  buildOverview,
  failedItem,
  overviewKpis,
  reauthItem,
  recentItem,
  recentRelative,
  splitCount,
  trendPoints,
  upcomingItem,
  whenLabels,
  type FailedTargetRow,
  type ListPostRow,
  type OverviewInput,
} from './overview.projection.js'

const TZ = 'America/New_York'
/** Fri Nov 21 2025, 10:40 AM New York (the seed clock). */
const NOW = new Date('2025-11-21T15:40:00.000Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR

const sync = { status: 'ok' as const, lastSyncAt: 0 }

/** A minimal engine result: `daily` points carry per-platform views. */
function computation(over: { data?: Partial<AnalyticsData>; engagement?: AnalyticsComputation['engagement']; platformViewsDelta?: AnalyticsComputation['platformViewsDelta'] } = {}): AnalyticsComputation {
  const data: AnalyticsData = {
    empty: false,
    window: { from: '2025-11-19', to: '2025-11-21', days: 3 },
    refreshedAt: 0,
    sync: { tiktok: sync, instagram: sync, youtube: sync, facebook: sync },
    platforms: ['tiktok', 'facebook'],
    metrics: {
      views: { value: 1_284_000, delta: 12.43 },
      reach: { value: null, delta: null },
      likes: { value: 1, delta: 1 },
      comments: { value: 1, delta: 1 },
      shares: { value: 1, delta: 1 },
      engRate: { value: 6.78, delta: 0.36 },
      posts: { value: 148, delta: 18 },
    },
    reachExcludes: [],
    daily: [
      { date: '2025-11-19', engagements: 300, rate: 6, published: 1, failed: 0, tiktok: 1000, facebook: 500 },
      { date: '2025-11-20', engagements: 600, rate: 6, published: 1, failed: 0, tiktok: 2000, facebook: 1000 },
      { date: '2025-11-21', engagements: 450, rate: 6, published: 1, failed: 0, tiktok: 3000, facebook: 0 },
    ],
    byPlatform: [
      { platform: 'tiktok', views: 612_345, reach: null, likes: 0, comments: 0, shares: 0, saves: null, engagements: 0, engRate: 0, posts: 0 },
      { platform: 'facebook', views: 86_012, reach: null, likes: 0, comments: 0, shares: 0, saves: null, engagements: 0, engRate: 0, posts: 0 },
    ],
    content: [],
    ...over.data,
  }
  return { data, engagement: over.engagement ?? { value: 86_340, delta: 8.08 }, platformViewsDelta: over.platformViewsDelta ?? { tiktok: 12.4, facebook: -6.4 } }
}

describe('overviewKpis', () => {
  it('formats the cards from the engine metrics (compact values, deltas to 0.1)', () => {
    const k = overviewKpis(computation())
    expect(k.published).toEqual({ value: 148, delta: 18 })
    expect(k.views).toEqual({ value: '1.28M', deltaPct: 12.4 })
    expect(k.engagement).toEqual({ value: '86.3K', deltaPct: 8.1 })
    expect(k.engagementRate).toEqual({ value: 6.8, deltaPt: 0.4 })
  })

  it('platform split: whole thousands, deltas rounded to whole percent, engine order', () => {
    expect(overviewKpis(computation()).platformSplit).toEqual([
      { platform: 'tiktok', value: '612K', deltaPct: 12 },
      { platform: 'facebook', value: '86K', deltaPct: -6 },
    ])
  })

  it('treats missing deltas as 0 and never emits -0', () => {
    const k = overviewKpis(
      computation({
        data: { metrics: { ...computation().data.metrics, views: { value: 0, delta: null }, engRate: { value: 0, delta: -0.01 }, posts: { value: 0, delta: null } } },
        engagement: { value: null, delta: null },
        platformViewsDelta: { tiktok: null, facebook: -0.2 },
      }),
    )
    expect(k.views).toEqual({ value: '0', deltaPct: 0 })
    expect(k.engagement).toEqual({ value: '0', deltaPct: 0 })
    expect(Object.is(k.engagementRate.deltaPt, -0)).toBe(false)
    expect(k.published).toEqual({ value: 0, delta: 0 })
    expect(k.platformSplit.map((p) => p.deltaPct)).toEqual([0, 0])
    expect(Object.is(k.platformSplit[1]!.deltaPct, -0)).toBe(false)
  })
})

describe('splitCount', () => {
  it.each([
    [612_345, '612K'],
    [86_012, '86K'],
    [59_200, '59K'],
    [1_700_000, '1.70M'],
    [999_499, '999K'],
    [400, '400'],
  ])('%d → %s', (n, s) => expect(splitCount(n)).toBe(s))
})

describe('trendPoints', () => {
  it('sums the visible platforms per day and normalises the busiest day to 180', () => {
    expect(trendPoints(computation())).toEqual([
      { date: '2025-11-19', views: 1500, engagement: 300, spark: 90 },
      { date: '2025-11-20', views: 3000, engagement: 600, spark: 180 },
      { date: '2025-11-21', views: 3000, engagement: 450, spark: 180 },
    ])
  })

  it('an empty scope still has one zero point per day of the window', () => {
    const c = computation({ data: { empty: 'no-data', daily: [], byPlatform: [], platforms: [], window: { from: '2025-11-15', to: '2025-11-21', days: 7 } } })
    const t = trendPoints(c)
    expect(t.map((p) => p.date)).toEqual(['2025-11-15', '2025-11-16', '2025-11-17', '2025-11-18', '2025-11-19', '2025-11-20', '2025-11-21'])
    expect(t.every((p) => p.views === 0 && p.engagement === 0 && p.spark === 0)).toBe(true)
  })
})

/* ── Needs attention ───────────────────────────────────────────────── */

const failedRow = (over: Partial<FailedTargetRow> = {}): FailedTargetRow => ({
  id: 'job_8f21c4',
  platform: 'tiktok',
  error: jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }),
  post: { title: 'Spring drop teaser' },
  account: { platform: 'tiktok', name: 'Northwind Studio', handle: '@northwind.studio' },
  ...over,
})

describe('failedItem', () => {
  it('uses the error short text; a reconnect remedy sends the user to the drawer', () => {
    expect(failedItem(failedRow())).toEqual({
      id: 'job_8f21c4',
      kind: 'failed',
      platform: 'tiktok',
      title: 'Spring drop teaser',
      context: 'TikTok · @northwind.studio',
      reason: 'Video exceeds 10 min limit',
      action: 'retry',
    })
    const fb = failedItem(
      failedRow({
        id: 'job_6a9e21',
        platform: 'facebook',
        error: jobError('ERR_PERMISSION_REVOKED', 'facebook', { page: 'Northwind Studio' }),
        post: { title: 'Store opening recap' },
        account: { platform: 'facebook', name: 'Northwind Studio', handle: 'facebook.com/northwindstudio' },
      }),
    )
    expect(fb).toMatchObject({ context: 'Facebook · Northwind Studio', reason: 'Page permission revoked', action: 'details' })
    const yt = failedItem(failedRow({ platform: 'youtube', error: jobError('ERR_QUOTA_EXCEEDED', 'youtube'), account: { platform: 'youtube', name: 'Northwind Studio', handle: '@northwindstudio' } }))
    expect(yt).toMatchObject({ context: 'YouTube · Northwind Studio', reason: 'Daily upload quota exceeded', action: 'retry' })
  })

  it('a missing or malformed error still lists the target (retryable)', () => {
    expect(failedItem(failedRow({ error: null }))).toMatchObject({ reason: 'Publishing failed', action: 'retry' })
    expect(failedItem(failedRow({ error: { title: 'x' } }))).toMatchObject({ reason: 'Publishing failed', action: 'retry' })
  })
})

describe('reauthItem', () => {
  const ig = { id: 'acc_ig_shop', platform: 'instagram' as Platform, name: 'Northwind Shop', handle: '@northwind.shop', tokenExpiresAt: new Date(NOW.getTime() + 2 * DAY) }

  it('token expiring: days left rounded up', () => {
    expect(reauthItem(ig, NOW)).toEqual({
      id: 'acc_ig_shop',
      kind: 'reauth',
      platform: 'instagram',
      title: '@northwind.shop',
      context: 'Instagram · token expires in 2 days',
      reason: 'Token expires in 2 days',
      action: 'reconnect',
    })
    expect(reauthItem({ ...ig, tokenExpiresAt: new Date(NOW.getTime() + 3 * HOUR) }, NOW)).toMatchObject({ reason: 'Token expires in 1 day', context: 'Instagram · token expires in 1 day' })
    expect(reauthItem({ ...ig, tokenExpiresAt: new Date(NOW.getTime() + DAY + 1) }, NOW).reason).toBe('Token expires in 2 days')
  })

  it('token expired (or unknown): Facebook accounts are Pages, titles without @ use the name', () => {
    const fb = { id: 'acc_fb_outlet', platform: 'facebook' as Platform, name: 'Northwind Outlet', handle: 'facebook.com/northwindoutlet', tokenExpiresAt: new Date('2025-11-18T17:00:00Z') }
    expect(reauthItem(fb, NOW)).toMatchObject({ title: 'Northwind Outlet', context: 'Facebook Page · token expired', reason: 'Token expired', action: 'reconnect' })
    expect(reauthItem({ ...fb, tokenExpiresAt: null }, NOW).reason).toBe('Token expired')
    expect(reauthItem({ ...fb, tokenExpiresAt: NOW }, NOW).reason).toBe('Token expired')
  })
})

/* ── Upcoming & recent ─────────────────────────────────────────────── */

describe('whenLabels (workspace zone)', () => {
  it('today, tomorrow, later', () => {
    expect(whenLabels(new Date('2025-11-21T21:30:00Z'), NOW, TZ)).toEqual({ when: 'Today · 4:30 PM', whenShort: 'Today · 4:30 PM', next: 'today at 4:30 PM' })
    expect(whenLabels(new Date('2025-11-22T14:00:00Z'), NOW, TZ)).toEqual({ when: 'Tomorrow · 9:00 AM', whenShort: 'Tomorrow · 9:00 AM', next: 'tomorrow at 9:00 AM' })
    expect(whenLabels(new Date('2025-11-23T23:00:00Z'), NOW, TZ)).toEqual({ when: 'Sun, Nov 23 · 6:00 PM', whenShort: 'Sun · 6:00 PM', next: 'Sun, Nov 23 at 6:00 PM' })
  })

  it('days are calendar days in the zone, not UTC dates', () => {
    // 03:00Z on Nov 22 is still Friday 10 PM in New York.
    expect(whenLabels(new Date('2025-11-22T03:00:00Z'), NOW, TZ).when).toBe('Today · 10:00 PM')
    expect(whenLabels(new Date('2025-11-22T03:00:00Z'), NOW, 'UTC').when).toBe('Tomorrow · 3:00 AM')
  })
})

describe('recentRelative', () => {
  it('whole hours the same day (at least 1), Yesterday before midnight', () => {
    expect(recentRelative(new Date('2025-11-21T14:01:00Z'), NOW, TZ)).toBe('1h ago')
    expect(recentRelative(new Date('2025-11-21T15:20:00Z'), NOW, TZ)).toBe('1h ago')
    expect(recentRelative(new Date('2025-11-21T07:39:00Z'), NOW, TZ)).toBe('8h ago')
    expect(recentRelative(new Date('2025-11-21T04:59:00Z'), NOW, TZ)).toBe('Yesterday')
    expect(recentRelative(new Date('2025-11-20T17:00:00Z'), NOW, TZ)).toBe('Yesterday')
  })
})

const post = (targets: ListPostRow['targets'], over: Partial<ListPostRow> = {}): ListPostRow => ({ id: 'post_x', title: 'Fabric care tips #3', tone: 'sunset', targets, ...over })

describe('list rows', () => {
  it('upcoming: distinct platforms in target order, cancelled targets left out', () => {
    const p = post([
      { platform: 'tiktok', status: 'scheduled' },
      { platform: 'instagram', status: 'scheduled' },
      { platform: 'youtube', status: 'cancelled' },
      { platform: 'instagram', status: 'scheduled' },
      { platform: 'facebook', status: 'draft' },
    ])
    expect(upcomingItem(p, new Date('2025-11-22T14:00:00Z'), NOW, TZ)).toEqual({
      id: 'post_x',
      title: 'Fabric care tips #3',
      when: 'Tomorrow · 9:00 AM',
      whenShort: 'Tomorrow · 9:00 AM',
      tone: 'sunset',
      platforms: ['tiktok', 'instagram', 'facebook'],
    })
  })

  it('recent: published platforms and "relative · views"', () => {
    const p = post(
      [
        { platform: 'tiktok', status: 'published' },
        { platform: 'instagram', status: 'published' },
        { platform: 'facebook', status: 'failed' },
      ],
      { id: 'post_morning', title: 'Morning routine with Lena', tone: 'forest' },
    )
    expect(recentItem(p, new Date('2025-11-21T14:01:00Z'), 218_000, NOW, TZ)).toEqual({
      id: 'post_morning',
      title: 'Morning routine with Lena',
      when: '1h ago',
      whenShort: '1h ago',
      meta: '1h ago · 218K views',
      tone: 'forest',
      platforms: ['tiktok', 'instagram'],
    })
    expect(recentItem(p, new Date('2025-11-21T14:01:00Z'), 0, NOW, TZ).meta).toBe('1h ago · 0 views')
  })
})

/* ── Whole page ────────────────────────────────────────────────────── */

describe('buildOverview', () => {
  const base: OverviewInput = {
    now: NOW,
    timeZone: TZ,
    analytics: computation(),
    scheduledCount: 36,
    failedCount: 3,
    failed: [failedRow()],
    reauth: [{ id: 'acc_fb_outlet', platform: 'facebook', name: 'Northwind Outlet', handle: 'facebook.com/northwindoutlet', tokenExpiresAt: null }],
    upcoming: [
      { post: post([{ platform: 'instagram', status: 'scheduled' }], { id: 'post_autumn', title: 'Autumn lookbook reel' }), at: new Date('2025-11-21T21:30:00Z') },
      { post: post([{ platform: 'tiktok', status: 'scheduled' }]), at: new Date('2025-11-22T14:00:00Z') },
    ],
    recent: [],
  }

  it('"Next" is the first upcoming post; attention = failed rows then reauth rows; counts from the inputs', () => {
    const o = buildOverview(base)
    expect(o.metrics.scheduled).toEqual({ value: 36, nextAt: '4:30 PM', nextLabel: 'today at 4:30 PM' })
    // The count covers every failed target even when the listed rows are capped.
    expect(o.metrics.attention).toEqual({ failed: 3, reauth: 1 })
    expect(o.attention.map((a) => `${a.kind}:${a.id}`)).toEqual(['failed:job_8f21c4', 'reauth:acc_fb_outlet'])
    expect(o.upcoming.map((u) => `${u.title} · ${u.when}`)).toEqual(['Autumn lookbook reel · Today · 4:30 PM', 'Fabric care tips #3 · Tomorrow · 9:00 AM'])
    expect(o.recent).toEqual([])
    expect(o.trend).toHaveLength(3)
  })

  it('nothing upcoming', () => {
    expect(buildOverview({ ...base, upcoming: [] }).metrics.scheduled).toEqual({ value: 36, nextAt: '—', nextLabel: 'nothing scheduled' })
  })
})
