import type { Platform } from '@smm/shared'
import type { AnalyticsData, AnalyticsMeta } from '@smm/shared/analytics'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PeriodicSchedulers } from '../../src/infra/queue/periodic-schedulers.service.js'
import { JOB, QUEUES, type Queues } from '../../src/infra/queue/queue-names.js'
import { AnalyticsEngine } from '../../src/modules/analytics/analytics.engine.js'
import { SchedulerJobRegistry } from '../../src/modules/publishing/pipeline/sweep.processor.js'
import { ProviderError } from '../../src/providers/provider-errors.js'
import { INSIGHTS_PROVIDERS, type InsightsProvider } from '../../src/providers/provider.types.js'
import { SandboxScenarioService } from '../../src/providers/sandbox/scenario.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'
import { fixturePost } from '../helpers/fixtures.js'

let e2e: E2E
let maya: TestClient
let providers: Record<Platform, InsightsProvider>

const NOW = Date.parse('2025-11-21T15:40:00.000Z')
const MIN = 60_000

beforeAll(async () => {
  e2e = await bootE2E()
  maya = await e2e.login()
  providers = e2e.get(INSIGHTS_PROVIDERS)
})
afterAll(async () => {
  await e2e?.close()
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** Re-seed (truncates sessions too) and log Maya in again. */
async function fresh() {
  await e2e.reset()
  maya = await e2e.login()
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

/** The KPI row as the page renders it. */
function kpis(d: AnalyticsData) {
  const m = d.metrics
  const pct = (x: number | null) => (x === null ? '—' : signedPct(x))
  return [
    `Views ${compact(m.views.value ?? 0)} ${pct(m.views.delta)}`,
    m.reach.value === null ? 'Reach N/A —' : `Reach ${compact(m.reach.value)} ${pct(m.reach.delta)}`,
    `Likes ${compact(m.likes.value ?? 0)} ${pct(m.likes.delta)}`,
    `Comments ${compact(m.comments.value ?? 0)} ${pct(m.comments.delta)}`,
    `Shares ${compact(m.shares.value ?? 0)} ${pct(m.shares.delta)}`,
    `Eng. rate ${percent(m.engRate.value ?? 0)} ${signedPt(m.engRate.delta ?? 0)}`,
    `Published ${m.posts.value ?? 0} ${signedInt(m.posts.delta ?? 0)}`,
  ]
}
/** Platform comparison rows. */
const comparison = (d: AnalyticsData) =>
  d.byPlatform.map(
    (r) => `${r.platform} ${kWhole(r.views)} ${r.reach === null ? 'N/A' : kWhole(r.reach)} ${kOne(r.likes)} ${kOne(r.comments)} ${kOne(r.shares)} ${r.saves === null ? 'N/A' : kOne(r.saves)} ${compact(r.engagements)} ${percent(r.engRate)} ${Math.round(r.posts)}`,
  )
/** Top content rows (sorted by views, as the page does by default). */
const topContent = (d: AnalyticsData) =>
  [...d.content].sort((a, b) => b.views - a.views).map((c) => `${c.title} · ${c.platforms.join('+')} · ${compact(c.views)} ${percent(c.engRate)} ${compact(c.likes)} ${compact(c.comments)} ${c.shares === null ? 'N/A' : compact(c.shares)}`)

const get = async (client: TestClient, query: string) => {
  const res = await client.get(`/api/analytics${query}`)
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body as AnalyticsData
}

describe('GET /api/analytics/meta (#9)', () => {
  it('returns the data window and the account groups in position order', async () => {
    const res = await maya.get('/api/analytics/meta')
    expect(res.status).toBe(200)
    expect(res.body as AnalyticsMeta).toEqual({
      dataStart: '2025-08-24',
      dataEnd: '2025-11-21',
      maxRangeDays: 90,
      historyDays: 180,
      accounts: [
        { value: 'northwind.studio', label: '@northwind.studio', platforms: ['tiktok', 'instagram'], accountIds: ['acc_tt_studio', 'acc_ig_studio'] },
        { value: 'northwind.shop', label: '@northwind.shop', platforms: ['instagram'], accountIds: ['acc_ig_shop'] },
        { value: 'northwind-yt', label: 'Northwind Studio (YouTube)', platforms: ['youtube'], accountIds: ['acc_yt_studio'] },
        { value: 'northwind-fb', label: 'Northwind Studio (Facebook)', platforms: ['facebook'], accountIds: ['acc_fb_studio'] },
        { value: 'northwind.kids', label: '@northwind.kids', platforms: ['tiktok'], accountIds: [] },
      ],
    })
  })

  it('caps dataEnd at today in the workspace zone', async () => {
    await e2e.clock.set({ now: new Date('2025-11-15T15:00:00Z') })
    try {
      const meta = (await maya.get('/api/analytics/meta')).body as AnalyticsMeta
      expect(meta).toMatchObject({ dataStart: '2025-08-18', dataEnd: '2025-11-15' })
    } finally {
      await e2e.clock.reset()
    }
  })
})

describe('GET /api/analytics (#10) — seeded figures', () => {
  it('default view (last 30 days, all platforms, all accounts)', async () => {
    const d = await get(maya, '')
    expect(d.empty).toBe(false)
    expect(d.window).toEqual({ from: '2025-10-23', to: '2025-11-21', days: 30 })
    expect(d.platforms).toEqual(['tiktok', 'instagram', 'youtube', 'facebook'])
    expect(d.reachExcludes).toEqual(['tiktok'])
    expect(d.refreshedAt).toBe(NOW - 14 * MIN)
    for (const p of ['tiktok', 'instagram', 'youtube', 'facebook'] as const) expect(d.sync[p]).toEqual({ status: 'ok', lastSyncAt: NOW - 14 * MIN })
    expect(kpis(d)).toEqual(['Views 1.28M +12.4%', 'Reach 842K +6.2%', 'Likes 64.2K +9.8%', 'Comments 5.9K −3.1%', 'Shares 7.1K +15.0%', 'Eng. rate 6.8% +0.4 pt', 'Published 148 +18'])
    expect(comparison(d)).toEqual([
      'tiktok 612K N/A 31.8K 2.4K 4.2K 3.9K 38.4K 7.9% 52',
      'instagram 384K 402K 21.6K 2.1K 1.9K 5.2K 25.6K 6.4% 46',
      'youtube 198K 286K 7.9K 1.1K 0.7K N/A 9.7K 5.1% 24',
      'facebook 86K 154K 2.9K 0.3K 0.3K N/A 3.5K 3.2% 26',
    ])
    expect(d.daily).toHaveLength(30)
    expect(d.daily[0]).toEqual({ date: '2025-10-23', engagements: 2630, rate: 6.99, published: 4, failed: 0, tiktok: 18050, instagram: 12040, youtube: 7370, facebook: 2980 })
    expect(d.daily[29]).toEqual({ date: '2025-11-21', engagements: 3550, rate: 8.27, published: 6, failed: 0, tiktok: 30600, instagram: 18520, youtube: 13360, facebook: 4020 })
    expect(d.daily.filter((p) => p.failed).map((p) => p.date)).toEqual(['2025-10-26', '2025-11-07', '2025-11-14'])
    expect(topContent(d)).toEqual([
      'Morning routine with Lena · tiktok+instagram · 218K 9.4% 14.2K 1.1K 2.3K',
      'Studio tour — 60s cut · youtube+facebook+tiktok · 164K 6.1% 7.8K 612 1.4K',
      'Fabric care tips #2 · tiktok · 131K 8.8% 9.6K 804 1.1K',
      'Night shoot BTS · instagram · 92.4K 7.2% 5.9K 422 688',
      'Q&A with the founders · youtube · 61.0K 4.9% 2.4K 538 N/A',
      'Store opening recap · facebook+instagram · 48.2K 5.6% 2.1K 190 240',
      'Spring drop teaser · tiktok · 44.7K 8.1% 3.1K 260 410',
      'Packaging unboxing · instagram+facebook · 39.5K 6.7% 2.2K 175 160',
      'Behind the seams ep. 3 · youtube · 33.1K 4.4% 1.2K 140 N/A',
      'Autumn lookbook teaser · instagram+tiktok · 28.4K 7.4% 1.8K 120 190',
      'Fabric care tips #1 · tiktok · 21.9K 8.3% 1.5K 98 150',
      'Holiday hours update · facebook · 12.6K 3.1% 310 42 35',
    ])
    // Explicit default filters return the same body.
    expect(await get(maya, '?from=2025-10-23&to=2025-11-21&platform=all&account=all')).toEqual(d)
  })

  it('7d, 90d and custom Nov 1 – Nov 21', async () => {
    const d7 = await get(maya, '?from=2025-11-15&to=2025-11-21')
    expect(d7.window.days).toBe(7)
    expect(kpis(d7)).toEqual(['Views 351K +3.8%', 'Reach 240K +8.8%', 'Likes 16.0K −10.1%', 'Comments 1.5K −19.1%', 'Shares 1.8K −7.0%', 'Eng. rate 6.1% −0.5 pt', 'Published 39 +1'])
    expect(d7.content.map((c) => c.id).sort()).toEqual(['c1', 'c12', 'c6', 'c7'])

    const d90 = await get(maya, '?from=2025-08-24&to=2025-11-21')
    expect(d90.window).toEqual({ from: '2025-08-24', to: '2025-11-21', days: 90 })
    expect(kpis(d90)).toEqual(['Views 3.54M +13.5%', 'Reach 2.32M +6.5%', 'Likes 176K +9.5%', 'Comments 16.1K −3.4%', 'Shares 19.4K +14.8%', 'Eng. rate 6.7% +0.3 pt', 'Published 409 +24'])
    expect(comparison(d90)[0]).toBe('tiktok 1.70M N/A 87.1K 6.6K 11.5K 10.7K 105K 7.8% 125')
    expect(d90.content).toHaveLength(17)
    expect(d90.daily.reduce((a, p) => a + p.failed, 0)).toBe(6)

    const custom = await get(maya, '?from=2025-11-01&to=2025-11-21')
    expect(custom.window).toEqual({ from: '2025-11-01', to: '2025-11-21', days: 21 })
    expect(kpis(custom)).toEqual(['Views 967K +25.0%', 'Reach 647K +22.1%', 'Likes 46.6K +11.5%', 'Comments 4.3K −0.8%', 'Shares 5.1K +16.0%', 'Eng. rate 6.5% −0.2 pt', 'Published 110 +19'])
    expect(custom.content).toHaveLength(9)
  })

  it('each platform', async () => {
    const tt = await get(maya, '?platform=tiktok')
    expect(tt.platforms).toEqual(['tiktok'])
    expect(tt.reachExcludes).toEqual(['tiktok'])
    expect(kpis(tt)).toEqual(['Views 612K +12.4%', 'Reach N/A —', 'Likes 31.8K +10.1%', 'Comments 2.4K −2.8%', 'Shares 4.2K +15.3%', 'Eng. rate 8.0% +0.4 pt', 'Published 52 +11'])
    expect(topContent(tt)[0]).toBe('Morning routine with Lena · tiktok · 135K 9.4% 8.8K 682 1.4K')
    expect(tt.daily[0]).toEqual({ date: '2025-10-23', engagements: 1406, rate: 8.37, published: 2, failed: 0, tiktok: 18050 })

    const ig = await get(maya, '?platform=instagram')
    expect(kpis(ig)).toEqual(['Views 384K +12.4%', 'Reach 402K +6.2%', 'Likes 21.6K +9.8%', 'Comments 2.1K −3.1%', 'Shares 1.9K +14.9%', 'Eng. rate 6.5% +0.4 pt', 'Published 46 +0'])
    expect(ig.reachExcludes).toEqual([])

    const yt = await get(maya, '?platform=youtube')
    expect(kpis(yt)).toEqual(['Views 198K +12.4%', 'Reach 286K +6.2%', 'Likes 7.9K +9.1%', 'Comments 1.1K −3.7%', 'Shares 700 +14.2%', 'Eng. rate 5.2% +0.3 pt', 'Published 24 −2'])

    const fb = await get(maya, '?platform=facebook')
    expect(kpis(fb)).toEqual(['Views 86.0K +12.4%', 'Reach 154K +6.2%', 'Likes 2.9K +8.8%', 'Comments 300 −3.9%', 'Shares 300 +13.9%', 'Eng. rate 3.2% +0.3 pt', 'Published 26 +9'])
    expect(topContent(fb)).toEqual([
      'Studio tour — 60s cut · facebook · 27.9K 6.1% 1.3K 104 238',
      'Store opening recap · facebook · 26.5K 5.6% 1.2K 105 132',
      'Holiday hours update · facebook · 12.6K 3.1% 310 42 35',
      'Packaging unboxing · facebook · 11.8K 6.7% 660 53 48',
    ])
  })

  it('each account group', async () => {
    const studio = await get(maya, '?account=northwind.studio')
    expect(studio.platforms).toEqual(['tiktok', 'instagram'])
    expect(kpis(studio)).toEqual(['Views 850K +12.4%', 'Reach 249K +6.2%', 'Likes 45.2K +10.0%', 'Comments 3.7K −2.9%', 'Shares 5.4K +15.2%', 'Eng. rate 7.6% +0.4 pt', 'Published 81 +12'])
    expect(comparison(studio)).toEqual(['tiktok 612K N/A 31.8K 2.4K 4.2K 3.9K 38.4K 7.9% 52', 'instagram 238K 249K 13.4K 1.3K 1.2K 3.2K 15.9K 6.4% 29'])
    expect(studio.daily[0]).toEqual({ date: '2025-10-23', engagements: 1877, rate: 7.91, published: 3, failed: 0, tiktok: 18050, instagram: 7465 })
    expect(studio.content).toHaveLength(7)

    const shop = await get(maya, '?account=northwind.shop')
    expect(kpis(shop)).toEqual(['Views 146K +12.4%', 'Reach 153K +6.2%', 'Likes 8.2K +9.8%', 'Comments 798 −3.1%', 'Shares 722 +14.9%', 'Eng. rate 6.5% +0.4 pt', 'Published 17 −1'])
    expect(topContent(shop)).toEqual(['Packaging unboxing · instagram · 27.6K 6.7% 1.5K 122 112', 'Store opening recap · instagram · 21.7K 5.6% 945 86 108'])

    const yt = await get(maya, '?account=northwind-yt')
    expect(kpis(yt)).toEqual(['Views 198K +12.4%', 'Reach 286K +6.2%', 'Likes 7.9K +9.1%', 'Comments 1.1K −3.7%', 'Shares 700 +14.2%', 'Eng. rate 5.2% +0.3 pt', 'Published 24 −2'])

    const fb = await get(maya, '?account=northwind-fb')
    expect(kpis(fb)).toEqual(['Views 86.0K +12.4%', 'Reach 154K +6.2%', 'Likes 2.9K +8.8%', 'Comments 300 −3.9%', 'Shares 300 +13.9%', 'Eng. rate 3.2% +0.3 pt', 'Published 26 +9'])
  })

  it('no-data (account without data) and no-match (filters exclude every platform)', async () => {
    const kids = await get(maya, '?account=northwind.kids')
    expect(kids).toMatchObject({ empty: 'no-data', platforms: [], reachExcludes: [], daily: [], byPlatform: [], content: [], window: { from: '2025-10-23', to: '2025-11-21', days: 30 } })
    expect(kids.metrics.views).toEqual({ value: null, delta: null })

    const none = await get(maya, '?account=northwind-yt&platform=tiktok')
    expect(none).toMatchObject({ empty: 'no-match', platforms: [], daily: [], byPlatform: [], content: [] })
  })
})

describe('GET /api/analytics — validation', () => {
  const bad = async (query: string, message: RegExp) => {
    const res = await maya.get(`/api/analytics${query}`)
    expect(res.status, query).toBe(400)
    expect(res.body.error.code).toBe('VALIDATION_FAILED')
    expect(res.body.error.message).toMatch(message)
  }
  it('rejects malformed and out-of-range filters', async () => {
    await bad('?from=2025-11-21&to=2025-11-01', /on or before/)
    await bad('?from=2025-08-23&to=2025-11-21', /up to 90 days/)
    await bad('?from=2025-08-23&to=2025-08-30', /between 2025-08-24 and 2025-11-21/)
    await bad('?from=2025-11-20&to=2025-11-22', /between 2025-08-24 and 2025-11-21/)
    await bad('?from=2025-11-01', /both from and to/)
    await bad('?from=2025-02-30&to=2025-03-01', /valid date/)
    await bad('?from=nov&to=2025-11-21', /YYYY-MM-DD/)
    await bad('?platform=myspace', /platform/)
    await bad('?account=unknown.group', /Unknown account filter/)
    await bad('?account=' + encodeURIComponent('<script>'), /account/)
  })

  it('requires a session', async () => {
    expect((await e2e.anon.get('/api/analytics')).status).toBe(401)
    expect((await e2e.anon.get('/api/analytics/meta')).status).toBe(401)
    expect((await e2e.anon.post('/api/analytics/refresh')).status).toBe(401)
  })
})

describe('roles', () => {
  it('viewers and contributors read but cannot refresh or retry', async () => {
    for (const userId of ['usr_jonas', 'usr_priya']) {
      const client = await e2e.login(userId)
      expect((await client.get('/api/analytics')).status).toBe(200)
      expect((await client.get('/api/analytics/meta')).status).toBe(200)
      expect((await client.get('/api/analytics/best-times')).status).toBe(200)
      const refresh = await client.post('/api/analytics/refresh')
      expect(refresh.status).toBe(403)
      expect(refresh.body.error.code).toBe('FORBIDDEN')
      expect((await client.post('/api/analytics/sync/youtube/retry')).status).toBe(403)
    }
    // Nothing was synced by the rejected calls: the outage demo is still armed.
    expect((await e2e.get(SandboxScenarioService).get('ws_northwind')).youtubeInsightsOutage).toBe(true)
  })
})

describe('refresh (#11) and retry (#12) — the YouTube outage demo', () => {
  it('first refresh: YouTube fails with 503, the rest sync, metrics unchanged; Try again then succeeds', async () => {
    await fresh()
    const before = await get(maya, '')

    const refresh = await maya.post('/api/analytics/refresh')
    expect(refresh.status).toBe(200)
    expect(refresh.body).toEqual({ failed: ['youtube'] })

    const after = await get(maya, '')
    expect(after.refreshedAt).toBe(NOW)
    expect(after.sync).toEqual({
      tiktok: { status: 'ok', lastSyncAt: NOW },
      instagram: { status: 'ok', lastSyncAt: NOW },
      youtube: { status: 'error', lastSyncAt: NOW - 14 * MIN, code: 503 },
      facebook: { status: 'ok', lastSyncAt: NOW },
    })
    // Sandbox insights bring no new data: every figure is byte-identical.
    expect({ ...after, refreshedAt: 0, sync: null }).toEqual({ ...before, refreshedAt: 0, sync: null })
    // The error card is per platform: YouTube is filtered out of a TikTok-only view, still reported in sync.
    expect((await get(maya, '?platform=tiktok')).sync.youtube.status).toBe('error')

    const retry = await maya.post('/api/analytics/sync/youtube/retry')
    expect(retry.status).toBe(200)
    expect(retry.body).toEqual({ platform: 'youtube' })
    const healed = await get(maya, '')
    expect(healed.sync.youtube).toEqual({ status: 'ok', lastSyncAt: NOW })
    expect(healed.refreshedAt).toBe(NOW)

    // The outage was a one-off: the next refresh is clean.
    expect((await maya.post('/api/analytics/refresh')).body).toEqual({ failed: [] })
  })

  it('an editor can refresh; a failing retry answers 503 with the platform status', async () => {
    await fresh()
    const lena = await e2e.login('usr_lena')
    await e2e.get(SandboxScenarioService).patch('ws_northwind', { youtubeInsightsOutage: true })
    const res = await lena.post('/api/analytics/sync/youtube/retry')
    expect(res.status).toBe(503)
    expect(res.body.error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', message: 'Couldn’t reach YouTube. Please try again.', details: { platform: 'youtube', providerStatus: 503 } })
    const d = await get(lena, '')
    expect(d.sync.youtube).toEqual({ status: 'error', lastSyncAt: NOW - 14 * MIN, code: 503 })
    expect(d.refreshedAt).toBe(NOW - 14 * MIN)
    expect((await lena.post('/api/analytics/refresh')).body).toEqual({ failed: [] })
  })

  it('all four platforms failing → 503, states and refreshedAt still recorded', async () => {
    await fresh()
    for (const p of ['tiktok', 'instagram', 'youtube', 'facebook'] as const) vi.spyOn(providers[p], 'sync').mockRejectedValue(new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, 502, 'Bad gateway'))
    const res = await maya.post('/api/analytics/refresh')
    expect(res.status).toBe(503)
    expect(res.body.error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', details: { failed: ['tiktok', 'instagram', 'youtube', 'facebook'] } })
    const d = await get(maya, '')
    expect(d.refreshedAt).toBe(NOW)
    expect(Object.values(d.sync)).toEqual(Array(4).fill({ status: 'error', lastSyncAt: NOW - 14 * MIN, code: 502 }))
  })

  it('only connected accounts sync; a reauth failure flips the account without failing the platform (W4-3)', async () => {
    await fresh()
    const calls: string[] = []
    for (const p of ['tiktok', 'instagram', 'youtube', 'facebook'] as const) {
      vi.spyOn(providers[p], 'sync').mockImplementation(async (account) => {
        calls.push(account.id)
        if (account.id === 'acc_ig_lena') throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 401, 'Session expired')
        return { daily: [], posts: [] }
      })
    }
    expect((await maya.post('/api/analytics/refresh')).body).toEqual({ failed: [] })
    expect(calls).toEqual(['acc_tt_studio', 'acc_ig_studio', 'acc_ig_lena', 'acc_yt_studio', 'acc_fb_studio'])
    expect((await e2e.prisma.socialAccount.findUniqueOrThrow({ where: { id: 'acc_ig_lena' } })).status).toBe('reauth')
    expect((await get(maya, '')).sync.instagram).toEqual({ status: 'ok', lastSyncAt: NOW })
  })

  it('stores live insights: daily columns, Relay published/failed counts, one content row per platform post', async () => {
    await fresh()
    // A Relay post published to TikTok today (its platform id is reported by the sync) and a failed one.
    await fixturePost(e2e.prisma, {
      id: 'post_fx_an',
      title: 'Relay launch reel',
      targets: [
        { id: 'job_fx_an_pub', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'published', scheduledAt: new Date('2025-11-21T14:00:00Z'), publishedAt: new Date('2025-11-21T14:01:00Z'), externalPostId: 'tt_relay_1' },
        { id: 'job_fx_an_fail', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'failed', scheduledAt: new Date('2025-11-21T13:00:00Z') },
      ],
    })
    const day = { gte: new Date('2025-11-21T05:00:00Z'), lt: new Date('2025-11-22T05:00:00Z') } // Nov 21 in New York
    const relayPublished = await e2e.prisma.publishTarget.count({ where: { accountId: 'acc_tt_studio', status: 'published', publishedAt: day } })
    const relayFailed = await e2e.prisma.publishTarget.count({ where: { accountId: 'acc_tt_studio', status: 'failed', scheduledAt: day } })
    expect(relayPublished).toBeGreaterThanOrEqual(1)
    expect(relayFailed).toBeGreaterThanOrEqual(1)

    vi.spyOn(providers.tiktok, 'sync').mockImplementation(async (account, since) => {
      expect(since).toBe('2025-11-18')
      return {
        daily: [{ accountId: account.id, date: '2025-11-21', views: 40_000, engagements: 4_000, published: 99, failed: 99, likes: 3_000, comments: 500, shares: 500, saves: 100, reach: null } as never],
        posts: [
          { externalPostId: 'tt_123', accountId: account.id, publishedOn: '2025-11-21', views: 12_000, likes: 900, comments: 80, shares: 20, saves: null, reach: null, title: 'Native TikTok' } as never,
          { externalPostId: 'tt_relay_1', accountId: account.id, publishedOn: '2025-11-21', views: 5_000, likes: 400, comments: 40, shares: 10, saves: null, reach: null, title: 'caption text' } as never,
        ],
      }
    })
    expect((await maya.post('/api/analytics/refresh')).body).toEqual({ failed: ['youtube'] })
    const row = await e2e.prisma.metricDaily.findUniqueOrThrow({ where: { accountId_date: { accountId: 'acc_tt_studio', date: new Date('2025-11-21T00:00:00Z') } } })
    // published/failed come from Relay's own targets for that day, not from the platform (REVIEW W4-1).
    expect(row).toMatchObject({ views: 40_000, engagements: 4_000, likes: 3_000, comments: 500, shares: 500, saves: 100, reach: null, published: relayPublished, failed: relayFailed, platform: 'tiktok', workspaceId: 'ws_northwind' })

    const native = await e2e.prisma.contentInsight.findFirstOrThrow({ where: { workspaceId: 'ws_northwind', platform: 'tiktok', externalPostId: 'tt_123' }, include: { targets: true } })
    expect(native).toMatchObject({ title: 'Native TikTok', views: 12_000, engRate: 8.3, likes: 900, comments: 80, shares: 20, postId: null })
    expect(native.targets).toEqual([{ contentId: native.id, position: 0, platform: 'tiktok', accountId: 'acc_tt_studio', weight: 1 }])
    const linked = await e2e.prisma.contentInsight.findFirstOrThrow({ where: { workspaceId: 'ws_northwind', platform: 'tiktok', externalPostId: 'tt_relay_1' } })
    expect(linked).toMatchObject({ postId: 'post_fx_an', title: 'Relay launch reel', tone: 'ocean', views: 5_000 })

    const d = await get(maya, '?from=2025-11-21&to=2025-11-21&platform=tiktok')
    expect(d.daily[0]).toMatchObject({ date: '2025-11-21', tiktok: 40_000, engagements: 4_000 })
    expect(d.content.find((c) => c.id === native.id)).toMatchObject({ title: 'Native TikTok', platforms: ['tiktok'], views: 12_000 })
    expect(d.content.find((c) => c.id === linked.id)).toMatchObject({ title: 'Relay launch reel', platforms: ['tiktok'], views: 5_000 })
    // A second sync updates the same rows (unique per workspace + platform + external id).
    await maya.post('/api/analytics/refresh')
    expect(await e2e.prisma.contentInsight.count({ where: { externalPostId: { in: ['tt_123', 'tt_relay_1'] } } })).toBe(2)
    await fresh()
  })
})

describe('insights-sync job (DESIGN §7.8)', () => {
  it('runs through the scheduler queue registry, is not registered under a fixed clock, and syncs like a refresh', async () => {
    await fresh()
    expect(e2e.get(PeriodicSchedulers).allowed(JOB.insightsSync)).toBe(false)
    const schedulers = await (e2e.get(QUEUES) as Queues).scheduler.getJobSchedulers()
    expect(schedulers.map((s) => s.key)).not.toContain(JOB.insightsSync)

    const handler = e2e.get(SchedulerJobRegistry).get(JOB.insightsSync)
    expect(handler).toBeTypeOf('function')
    await handler!({ name: JOB.insightsSync, data: {} } as never)
    const d = await get(maya, '')
    expect(d.refreshedAt).toBe(NOW)
    expect(d.sync.youtube).toEqual({ status: 'error', lastSyncAt: NOW - 14 * MIN, code: 503 })
    expect(d.sync.tiktok).toEqual({ status: 'ok', lastSyncAt: NOW })
    expect(kpis(d)[0]).toBe('Views 1.28M +12.4%')
    await fresh()
  })
})

describe('GET /api/analytics/best-times (#13)', () => {
  it('returns the seeded slots', async () => {
    const res = await maya.get('/api/analytics/best-times')
    expect(res.status).toBe(200)
    expect(res.body).toEqual([
      { date: '2025-11-27', minutes: 1080, label: 'Thu 6:00 PM' },
      { date: '2025-11-28', minutes: 750, label: 'Fri 12:30 PM' },
      { date: '2025-11-29', minutes: 600, label: 'Sat 10:00 AM' },
    ])
    expect((await maya.get('/api/analytics/best-times?limit=1')).body).toEqual([{ date: '2025-11-27', minutes: 1080, label: 'Thu 6:00 PM' }])
    expect((await maya.get('/api/analytics/best-times?limit=11')).status).toBe(400)
    expect((await maya.get('/api/analytics/best-times?limit=0')).status).toBe(400)
  })

  it('never offers a past slot: past ones roll forward a week (W4-4)', async () => {
    await e2e.clock.set({ now: new Date('2025-11-28T00:00:00Z') })
    try {
      expect((await maya.get('/api/analytics/best-times')).body).toEqual([
        { date: '2025-11-28', minutes: 750, label: 'Fri 12:30 PM' },
        { date: '2025-11-29', minutes: 600, label: 'Sat 10:00 AM' },
        { date: '2025-12-04', minutes: 1080, label: 'Thu 6:00 PM' },
      ])
      // Analytics figures do not move with the clock: dataEnd stays at the newest data.
      expect((await maya.get('/api/analytics/meta')).body.dataEnd).toBe('2025-11-21')
    } finally {
      await e2e.clock.reset()
    }
  })
})

describe('tenancy', () => {
  it('another workspace sees only its own (empty) analytics and its refresh never touches Northwind', async () => {
    await fresh()
    const other = await e2e.login('usr_other')
    expect((await other.get('/api/analytics/meta')).body).toMatchObject({ accounts: [] })
    expect((await get(other, '')).empty).toBe('no-data')
    expect((await other.get('/api/analytics?account=northwind.studio')).status).toBe(400)
    expect((await other.post('/api/analytics/refresh')).body).toEqual({ failed: [] })
    expect((await e2e.get(SandboxScenarioService).get('ws_northwind')).youtubeInsightsOutage).toBe(true)
    const d = await get(maya, '')
    expect(d.refreshedAt).toBe(NOW - 14 * MIN)
    expect(d.sync.tiktok.lastSyncAt).toBe(NOW - 14 * MIN)
  })
})

describe('AnalyticsEngine.compute() for Overview', () => {
  it('exposes total engagement and per-platform view deltas for the same filters', async () => {
    const r = await e2e.get(AnalyticsEngine).compute('ws_northwind', { from: '2025-10-23', to: '2025-11-21', platform: 'all', account: 'all' })
    expect(compact(r.data.metrics.views.value!)).toBe('1.28M')
    expect(compact(r.engagement.value!)).toBe('86.3K')
    expect(signedPct(r.engagement.delta!)).toBe('+8.1%')
    expect(Object.values(r.platformViewsDelta).map((v) => Math.round(v!))).toEqual([12, 12, 12, 12])
  })
})
