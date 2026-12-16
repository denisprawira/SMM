/**
 * Overview (#7) against the seed (DESIGN §5.3 "Overview", §9.7, §9.8 #3–#6 and #12), plus agreement with
 * `GET /api/analytics`, validation, roles, tenancy, the upcoming/recent rules, and the "Needs attention" actions
 * (Retry → #44, Reconnect → #24), whose effect must show in Overview, the Monitoring badge count and the session.
 *
 * Producers only (APP_ROLE=api): a retried target stays `processing` instead of a worker failing it again, so the
 * counts are deterministic. The sandbox reconnect is completed by calling what the `oauth` worker would call.
 */
import { compactCount, type Session } from '@smm/shared'
import type { AnalyticsData, AnalyticsMeta } from '@smm/shared/analytics'
import type { OverviewData } from '@smm/shared/overview'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AccountConnectionsService } from '../../src/modules/accounts/account-connections.service.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'
import { fixturePost } from '../helpers/fixtures.js'

vi.hoisted(() => {
  process.env.APP_ROLE = 'api'
})

let e2e: E2E
let maya: TestClient

const NOW = Date.parse('2025-11-21T15:40:00.000Z')
const MIN = 60_000
const HOUR = 60 * MIN

beforeAll(async () => {
  e2e = await bootE2E()
  maya = await e2e.login()
})
afterAll(async () => {
  await e2e?.close()
})

/** Re-seed (truncates sessions too) and log Maya in again. */
async function fresh() {
  await e2e.reset()
  maya = await e2e.login()
}

const overview = async (client: TestClient, query = '') => {
  const res = await client.get(`/api/overview${query}`)
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body as OverviewData
}

/* ── The page's renderers (features/overview/overview-page.tsx) ────── */

const signed = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n)}`
const pct = (n: number) => `${signed(n)}%`

/** Desktop metric cards: label, value, delta chip, comparison text. */
function desktopCards(o: OverviewData, days = 30) {
  const m = o.metrics
  const total = m.attention.failed + m.attention.reauth
  return [
    `Published ${m.published.value} ${signed(m.published.delta)} posts vs. prev. ${days} days`,
    `Scheduled ${m.scheduled.value} Next ${m.scheduled.nextLabel}`,
    `Needs attention ${total} ${m.attention.failed} failed ${m.attention.reauth} need reauth`,
    `Total views ${m.views.value} ${pct(m.views.deltaPct)} vs. prev. ${days} days`,
    `Total engagement ${m.engagement.value} ${pct(m.engagement.deltaPct)} vs. prev. ${days} days`,
  ]
}
const tabletRate = (o: OverviewData) => `Eng. rate ${o.metrics.engagementRate.value}% ${signed(o.metrics.engagementRate.deltaPt)} pt`
const split = (o: OverviewData) => o.platformSplit.map((p) => `${p.platform} ${p.value} ${pct(p.deltaPct)}`)
const attentionRows = (o: OverviewData) => o.attention.map((a) => `${a.kind} ${a.id} | ${a.title} | ${a.context} | ${a.reason} | ${a.action}`)
const upcomingRows = (o: OverviewData) => o.upcoming.map((p) => `${p.title} · ${p.when} | ${p.whenShort} | ${p.tone} | ${p.platforms.join(',')}`)
const recentRows = (o: OverviewData) => o.recent.map((p) => `${p.title} · ${p.meta} | ${p.tone} | ${p.platforms.join(',')}`)

const SEED_ATTENTION = [
  'failed job_8f21c4 | Spring drop teaser | TikTok · @northwind.studio | Video exceeds 10 min limit | retry',
  'failed job_7d1049 | Behind the seams ep. 4 | YouTube · Northwind Studio | Daily upload quota exceeded | retry',
  'failed job_6a9e21 | Store opening recap | Facebook · Northwind Studio | Page permission revoked | details',
  'reauth acc_ig_shop | @northwind.shop | Instagram · token expires in 2 days | Token expires in 2 days | reconnect',
  'reauth acc_fb_outlet | Northwind Outlet | Facebook Page · token expired | Token expired | reconnect',
]
const SEED_UPCOMING = [
  'Autumn lookbook reel · Today · 4:30 PM | Today · 4:30 PM | sunset | instagram,tiktok',
  'Fabric care tips #3 · Tomorrow · 9:00 AM | Tomorrow · 9:00 AM | sunset | tiktok,instagram,facebook',
  'Studio tour — full cut · Tomorrow · 12:30 PM | Tomorrow · 12:30 PM | ocean | instagram,youtube,facebook',
  'Holiday window reveal · Sun, Nov 23 · 6:00 PM | Sun · 6:00 PM | forest | tiktok,instagram,youtube',
]
const SEED_RECENT = ['Morning routine with Lena · 1h ago · 218K views | forest | tiktok,instagram']

describe('GET /api/overview (#7) — seed figures', () => {
  it('default (30 days, all accounts): §9.7 metric cards', async () => {
    const o = await overview(maya)
    expect(desktopCards(o)).toEqual([
      'Published 148 +18 posts vs. prev. 30 days',
      'Scheduled 36 Next today at 4:30 PM',
      'Needs attention 5 3 failed 2 need reauth',
      'Total views 1.28M +12.4% vs. prev. 30 days',
      // §9.8 #6: likes + comments + shares + saves (was 86.4K); the chip stays +8.1%.
      'Total engagement 86.3K +8.1% vs. prev. 30 days',
    ])
    expect(tabletRate(o)).toBe('Eng. rate 6.8% +0.4 pt')
    expect(o.metrics.scheduled.nextAt).toBe('4:30 PM')
    // Same request with explicit defaults.
    expect(await overview(maya, '?range=30d&account=all')).toEqual(o)
  })

  it('platform split: Figma values, analytics deltas (§9.8 #5: +12% each)', async () => {
    expect(split(await overview(maya))).toEqual(['tiktok 612K +12%', 'instagram 384K +12%', 'youtube 198K +12%', 'facebook 86K +12%'])
  })

  it('needs attention: 3 failed targets (newest schedule first), then the 2 reauth accounts in account order', async () => {
    expect(attentionRows(await overview(maya))).toEqual(SEED_ATTENTION)
  })

  it('upcoming (§9.8 #3): derived from the store; posts already going out are not "next" (§9.8 #14)', async () => {
    const o = await overview(maya)
    expect(upcomingRows(o)).toEqual(SEED_UPCOMING)
    expect(o.upcoming[0]!.id).toBe('post_autumn')
  })

  it('recently published (§9.8 #3): a single row in the last 24 h', async () => {
    expect(recentRows(await overview(maya))).toEqual(SEED_RECENT)
  })

  it('trend (§9.8 #4): 30 daily points from the analytics series, sparkline normalised to the window', async () => {
    const o = await overview(maya)
    expect(o.trend).toHaveLength(30)
    expect(o.trend[0]!.date).toBe('2025-10-23')
    expect(o.trend.at(-1)!.date).toBe('2025-11-21')
    expect(compactCount(o.trend[0]!.views)).toBe('40.4K')
    expect(Math.max(...o.trend.map((t) => t.spark))).toBe(180)
    // Every day fits the desktop chart's fixed 0–77K axis and the sparkline's 0–200 domain.
    expect(o.trend.every((t) => t.views <= 77_000 && t.spark >= 0 && t.spark <= 200)).toBe(true)
  })

  it('7 and 90 days: one point per day; signed deltas (7 days has falls)', async () => {
    const week = await overview(maya, '?range=7d')
    expect(week.trend.map((t) => t.date)).toEqual(['2025-11-15', '2025-11-16', '2025-11-17', '2025-11-18', '2025-11-19', '2025-11-20', '2025-11-21'])
    expect(desktopCards(week, 7)).toEqual([
      'Published 39 +1 posts vs. prev. 7 days',
      'Scheduled 36 Next today at 4:30 PM',
      'Needs attention 5 3 failed 2 need reauth',
      'Total views 351K +3.8% vs. prev. 7 days',
      'Total engagement 21.4K −11.7% vs. prev. 7 days',
    ])
    expect(tabletRate(week)).toBe('Eng. rate 6.1% −0.5 pt')
    expect(split(week)).toEqual(['tiktok 163K −5%', 'instagram 105K +3%', 'youtube 59K +20%', 'facebook 25K +45%'])

    const quarter = await overview(maya, '?range=90d')
    expect(quarter.trend).toHaveLength(90)
    expect(quarter.trend[0]!.date).toBe('2025-08-24')
    expect(desktopCards(quarter, 90)[0]).toBe('Published 409 +24 posts vs. prev. 90 days')
    expect(split(quarter)).toEqual(['tiktok 1.70M +14%', 'instagram 1.06M +13%', 'youtube 547K +12%', 'facebook 238K +12%'])
  })
})

describe('agreement with GET /api/analytics (same engine, same window)', () => {
  const RANGES = [
    ['7d', 7],
    ['30d', 30],
    ['90d', 90],
  ] as const

  it('KPIs, split and trend equal the analytics figures for every range × account group', async () => {
    const meta = (await maya.get('/api/analytics/meta')).body as AnalyticsMeta
    for (const account of ['all', ...meta.accounts.map((a) => a.value)]) {
      for (const [range, days] of RANGES) {
        const from = new Date(Date.parse(`${meta.dataEnd}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10)
        const a = (await maya.get(`/api/analytics?from=${from}&to=${meta.dataEnd}&account=${account}`)).body as AnalyticsData
        const o = await overview(maya, `?range=${range}&account=${account}`)
        const label = `${range} ${account}`
        expect(o.metrics.published, label).toEqual({ value: a.metrics.posts.value ?? 0, delta: a.metrics.posts.delta ?? 0 })
        expect(o.metrics.views.value, label).toBe(compactCount(a.metrics.views.value ?? 0))
        expect(o.metrics.views.deltaPct, label).toBe(Math.round((a.metrics.views.delta ?? 0) * 10) / 10 || 0)
        expect(o.metrics.engagementRate.value, label).toBe(Math.round((a.metrics.engRate.value ?? 0) * 10) / 10)
        expect(o.platformSplit.map((p) => p.platform), label).toEqual(a.byPlatform.map((r) => r.platform))
        expect(o.trend, label).toHaveLength(days)
        if (a.empty === false) {
          expect(o.trend.map((t) => t.views), label).toEqual(a.daily.map((d) => a.platforms.reduce((s, p) => s + (d[p] ?? 0), 0)))
          expect(o.trend.map((t) => t.engagement), label).toEqual(a.daily.map((d) => d.engagements))
        }
      }
    }
  })
})

describe('account filter (§9.8 #12)', () => {
  it('the select lists "All accounts" + the 5 analytics groups', async () => {
    const meta = (await maya.get('/api/analytics/meta')).body as AnalyticsMeta
    expect(meta.accounts.map((a) => [a.value, a.label])).toEqual([
      ['northwind.studio', '@northwind.studio'],
      ['northwind.shop', '@northwind.shop'],
      ['northwind-yt', 'Northwind Studio (YouTube)'],
      ['northwind-fb', 'Northwind Studio (Facebook)'],
      ['northwind.kids', '@northwind.kids'],
    ])
  })

  it('@northwind.kids (no member accounts) yields zero metrics; lists stay workspace-wide', async () => {
    const o = await overview(maya, '?account=northwind.kids')
    expect(desktopCards(o)).toEqual([
      'Published 0 +0 posts vs. prev. 30 days',
      'Scheduled 36 Next today at 4:30 PM',
      'Needs attention 5 3 failed 2 need reauth',
      'Total views 0 +0% vs. prev. 30 days',
      'Total engagement 0 +0% vs. prev. 30 days',
    ])
    expect(tabletRate(o)).toBe('Eng. rate 0% +0 pt')
    expect(o.platformSplit).toEqual([])
    expect(o.trend).toHaveLength(30)
    expect(o.trend.every((t) => t.views === 0 && t.engagement === 0 && t.spark === 0)).toBe(true)
    expect(attentionRows(o)).toEqual(SEED_ATTENTION)
    expect(upcomingRows(o)).toEqual(SEED_UPCOMING)
    expect(recentRows(o)).toEqual(SEED_RECENT)
  })

  it('a single-platform group scopes the split and the chart', async () => {
    const fb = await overview(maya, '?account=northwind-fb')
    expect(split(fb)).toEqual(['facebook 86K +12%'])
    const studio = await overview(maya, '?account=northwind.studio')
    expect(studio.platformSplit.map((p) => p.platform)).toEqual(['tiktok', 'instagram'])
    expect(studio.trend).toHaveLength(30)
  })
})

describe('validation, auth, roles, tenancy', () => {
  it('rejects an unknown range or account filter with 400', async () => {
    for (const q of ['?range=14d', '?range=', '?account=bad%20value', `?account=${'a'.repeat(65)}`]) {
      const res = await maya.get(`/api/overview${q}`)
      expect(res.status, q).toBe(400)
      expect(res.body.error.code, q).toBe('VALIDATION_FAILED')
    }
    const unknown = await maya.get('/api/overview?account=northwind.nope')
    expect(unknown.status).toBe(400)
    expect(unknown.body.error).toMatchObject({ code: 'VALIDATION_FAILED', message: 'Unknown account filter.' })
  })

  it('needs a session', async () => {
    const res = await e2e.anon.get('/api/overview')
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('UNAUTHENTICATED')
  })

  it('viewers read it; retry needs an editor', async () => {
    const jonas = await e2e.login('usr_jonas')
    expect(desktopCards(await overview(jonas))[2]).toBe('Needs attention 5 3 failed 2 need reauth')
    expect((await jonas.post('/api/monitoring/jobs/retry', { ids: ['job_8f21c4'] })).status).toBe(403)
    const priya = await e2e.login('usr_priya')
    expect((await priya.post('/api/monitoring/jobs/retry', { ids: ['job_8f21c4'] })).status).toBe(403)
    expect((await jonas.post('/api/accounts/reconnect', { accountIds: ['acc_ig_shop'] })).status).toBe(403)
    expect((await overview(maya)).metrics.attention).toEqual({ failed: 3, reauth: 2 })
  })

  it('another workspace sees only its own data and cannot use Northwind groups', async () => {
    const other = await e2e.login('usr_other')
    const o = await overview(other)
    expect(o.metrics.attention).toEqual({ failed: 0, reauth: 0 })
    expect(o.attention).toEqual([])
    expect(o.upcoming).toEqual([])
    expect(o.recent).toEqual([])
    expect(o.metrics.scheduled.value).toBe(0)
    expect(o.metrics.published.value).toBe(0)
    expect((await other.get('/api/overview?account=northwind.studio')).status).toBe(400)
  })
})

describe('upcoming / recent rules (hand-made posts)', () => {
  it('next = earliest post with a scheduled target ahead and nothing going out; deleted posts never count', async () => {
    await fresh()
    const at = (minutesFromNow: number) => new Date(NOW + minutesFromNow * MIN)
    // Due in 10 min → the new "next".
    await fixturePost(e2e.prisma, { id: 'post_fx_soon', title: 'Soon', targets: [{ id: 'job_fx_soon', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'scheduled', scheduledAt: at(10) }] })
    // Earlier, but one target already published → already going out, not upcoming (its scheduled target still counts).
    await fixturePost(e2e.prisma, {
      id: 'post_fx_inflight',
      title: 'In flight',
      targets: [
        { id: 'job_fx_if_1', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'published', scheduledAt: at(-30), publishedAt: at(-29) },
        { id: 'job_fx_if_2', accountId: 'acc_ig_studio', platform: 'instagram', status: 'scheduled', scheduledAt: at(5) },
      ],
    })
    // Earliest of all, but deleted.
    await fixturePost(e2e.prisma, { id: 'post_fx_deleted', title: 'Deleted', deletedAt: new Date(NOW), targets: [{ id: 'job_fx_del', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'scheduled', scheduledAt: at(2) }] })
    // Only cancelled / past targets → not upcoming.
    await fixturePost(e2e.prisma, {
      id: 'post_fx_past',
      title: 'Past',
      targets: [
        { id: 'job_fx_past_1', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'scheduled', scheduledAt: at(-5) },
        { id: 'job_fx_past_2', accountId: 'acc_ig_studio', platform: 'instagram', status: 'cancelled', scheduledAt: at(3), cancelledFrom: 'scheduled' },
      ],
    })

    const o = await overview(maya)
    expect(o.metrics.scheduled).toEqual({ value: 39, nextAt: '10:50 AM', nextLabel: 'today at 10:50 AM' })
    expect(upcomingRows(o)).toEqual(['Soon · Today · 10:50 AM | Today · 10:50 AM | ocean | tiktok', ...SEED_UPCOMING.slice(0, 3)])
    // In flight: its published target is recent.
    expect(recentRows(o)).toEqual(['In flight · 1h ago · 0 views | ocean | tiktok', ...SEED_RECENT])
  })

  it('recent: (now − 24 h, now], latest publish first, "Yesterday" before midnight, published platforms only', async () => {
    await fresh()
    const ago = (minutes: number) => new Date(NOW - minutes * MIN)
    await fixturePost(e2e.prisma, {
      id: 'post_fx_late',
      title: 'Late last night',
      targets: [
        { id: 'job_fx_late_1', accountId: 'acc_fb_studio', platform: 'facebook', status: 'published', scheduledAt: ago(12 * 60), publishedAt: ago(12 * 60 - 1) },
        { id: 'job_fx_late_2', accountId: 'acc_yt_studio', platform: 'youtube', status: 'failed', scheduledAt: ago(12 * 60), error: null },
      ],
    })
    await fixturePost(e2e.prisma, { id: 'post_fx_old', title: 'Too old', targets: [{ id: 'job_fx_old', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'published', scheduledAt: ago(25 * 60), publishedAt: ago(25 * 60) }] })
    await fixturePost(e2e.prisma, { id: 'post_fx_future', title: 'Future publish', targets: [{ id: 'job_fx_fut', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'published', scheduledAt: new Date(NOW + HOUR), publishedAt: new Date(NOW + HOUR) }] })

    const o = await overview(maya)
    expect(recentRows(o)).toEqual([...SEED_RECENT, 'Late last night · Yesterday · 0 views | ocean | facebook'])
    // The failed fixture target joins "Needs attention" (no error snapshot → generic reason, retryable).
    expect(o.metrics.attention.failed).toBe(4)
    expect(attentionRows(o)).toContain('failed job_fx_late_2 | Late last night | YouTube · Northwind Studio | Publishing failed | retry')
  })
})

describe('needs attention actions', () => {
  it('Retry (#44) drops failed 3 → 2 in Overview, the Monitoring count and the session', async () => {
    await fresh()
    const before = (await maya.get('/api/session')).body as Session
    expect(before.failedJobs).toBe(3)

    const res = await maya.post('/api/monitoring/jobs/retry', { ids: ['job_8f21c4'] })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ changed: [{ id: 'job_8f21c4', title: 'Spring drop teaser', platform: 'tiktok' }] })

    const o = await overview(maya)
    expect(o.metrics.attention).toEqual({ failed: 2, reauth: 2 })
    expect(desktopCards(o)[2]).toBe('Needs attention 4 2 failed 2 need reauth')
    expect(attentionRows(o)).toEqual(SEED_ATTENTION.slice(1))
    expect((await maya.get('/api/monitoring/jobs/failed-count')).body).toEqual({ count: 2 })
    expect(((await maya.get('/api/session')).body as Session).failedJobs).toBe(2)
    // The retried post now has a target going out, so it is not "upcoming" either way; next stays 4:30 PM.
    expect(o.metrics.scheduled.nextLabel).toBe('today at 4:30 PM')

    // Retrying it again is a no-op (the web reports an error instead of a false success).
    expect((await maya.post('/api/monitoring/jobs/retry', { ids: ['job_8f21c4'] })).body).toEqual({ changed: [] })
  })

  it('Reconnect (#24): the account leaves the list while re-authorizing and stays out once reconnected', async () => {
    await fresh()
    const res = await maya.post('/api/accounts/reconnect', { accountIds: ['acc_ig_shop'] })
    expect(res.status).toBe(200)
    expect(res.body.authorizeUrls).toEqual([])

    let o = await overview(maya)
    expect(o.metrics.attention).toEqual({ failed: 3, reauth: 1 })
    expect(attentionRows(o)).toEqual([...SEED_ATTENTION.slice(0, 3), SEED_ATTENTION[4]])

    // Complete the sandbox consent the way the `oauth` worker does after `reconnectDelayMs`.
    const state = await e2e.prisma.oAuthState.findFirstOrThrow({ where: { workspaceId: 'ws_northwind', purpose: 'account_reconnect' }, orderBy: { createdAt: 'desc' } })
    await e2e.get(AccountConnectionsService).completeSandbox(state.id)
    const account = (await maya.get('/api/accounts/acc_ig_shop')).body as { status: string; reconnecting: boolean }
    expect(account).toMatchObject({ status: 'connected', reconnecting: false })

    o = await overview(maya)
    expect(o.metrics.attention).toEqual({ failed: 3, reauth: 1 })
    expect(desktopCards(o)[2]).toBe('Needs attention 4 3 failed 1 need reauth')
    expect(o.attention.map((a) => a.id)).toEqual(['job_8f21c4', 'job_7d1049', 'job_6a9e21', 'acc_fb_outlet'])
  })
})
