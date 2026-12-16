/**
 * Post Monitoring (#43–#49) against the canonical posts seed (DESIGN §9.4, §5.3).
 *
 * Literal figures are the Figma / mock ones. On top of them an *oracle* — the web mock's `query()` / `listJobs()` /
 * `exportJobsCsv()` ported line by line and run over the seed fixture — is compared with the API for a matrix of
 * filters, so every tab / range / platform / account / search / page figure matches the mock.
 */
import { jobError, type JobPost, type JobsPage, type PublishStatus } from '@smm/shared'
import { buildTimeline, publishedLabelAt, scheduledLabelAt, type TimelineEvent } from '@smm/shared/monitoring'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_ID, monitoringFixture, type FixturePost, type FixtureTarget } from '../../src/seed/lib/monitoring-fixture.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'
import { fixturePost } from '../helpers/fixtures.js'

// Producers only: retried / restored targets stay where the transitions put them (no worker picks them up).
vi.hoisted(() => {
  process.env.APP_ROLE = 'api'
})

let e2e: E2E
let maya: TestClient

beforeAll(async () => {
  e2e = await bootE2E()
  maya = await e2e.login('usr_maya')
})
afterAll(async () => {
  await e2e?.close()
})

/* ── Oracle: the mock, verbatim, over the fixture ───────────────────── */

type MockFilters = { status?: PublishStatus; platform?: string; account?: string; range: string; q?: string; page: number; grouped: boolean }
const FIXTURE = monitoringFixture()
const TODAY = 21
const STATUS_TABS = ['scheduled', 'processing', 'published', 'failed', 'cancelled', 'draft'] as const
const HANDLE: Record<string, string> = {
  acc_tt_studio: '@northwind.studio',
  acc_ig_studio: '@northwind.studio',
  acc_fb_studio: 'Northwind Studio',
  acc_yt_studio: 'Northwind Studio',
  acc_ig_shop: '@northwind.shop',
}
const URL_OF: Record<string, string> = {
  acc_tt_studio: 'https://www.tiktok.com/@northwind.studio',
  acc_ig_studio: 'https://www.instagram.com/northwind.studio/',
  acc_fb_studio: 'https://www.facebook.com/',
  acc_yt_studio: 'https://www.youtube.com/',
  acc_ig_shop: 'https://www.instagram.com/northwind.shop/',
}
const PLATFORM_LABEL: Record<string, string> = { tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube' }
const STATUS_LABEL: Record<string, string> = { scheduled: 'Scheduled', processing: 'Processing', published: 'Published', failed: 'Failed', cancelled: 'Cancelled', draft: 'Draft' }

function inRange(post: FixturePost, range: string) {
  if (range === 'oct-2025') return false
  if (post.day == null) return range === 'nov-2025'
  if (range === 'last-7') return post.day >= TODAY - 6 && post.day <= TODAY
  if (range === 'next-7') return post.day >= TODAY && post.day <= TODAY + 6
  return true
}
const accountOf = (t: FixtureTarget) => ACCOUNT_ID[t.account]
const matchesTarget = (t: FixtureTarget, f: MockFilters) => (!f.platform || t.platform === f.platform) && (!f.account || accountOf(t) === f.account)

function mockQuery(f: MockFilters) {
  const q = f.q?.trim().toLowerCase()
  const posts = FIXTURE.filter((p) => inRange(p, f.range) && (!q || p.title.toLowerCase().includes(q) || p.file.toLowerCase().includes(q)))
  const scoped = posts.flatMap((post) => post.targets.filter((t) => matchesTarget(t, f)).map((t) => ({ post, t })))
  const counts: Record<string, number> = { all: scoped.length }
  for (const s of STATUS_TABS) counts[s] = scoped.filter(({ t }) => t.status === s).length
  const matching = scoped.filter(({ t }) => !f.status || t.status === f.status)
  const matchingPosts = posts.filter((p) => matching.some(({ post }) => post === p))
  return { counts, matching, matchingPosts }
}

function mockList(f: MockFilters) {
  const { counts, matching, matchingPosts } = mockQuery(f)
  const size = f.grouped ? 8 : 16
  const total = f.grouped ? matchingPosts.length : matching.length
  const pageCount = Math.max(1, Math.ceil(total / size))
  const page = Math.min(Math.max(1, f.page), pageCount)
  const start = (page - 1) * size
  return {
    grouped: f.grouped,
    postIds: f.grouped ? matchingPosts.slice(start, start + size).map((p) => p.id) : [],
    rowIds: f.grouped ? [] : matching.slice(start, start + size).map(({ t }) => t.id),
    counts,
    totalPosts: matchingPosts.length,
    totalTargets: matching.length,
    page,
    pageCount,
  }
}

function formatClock(totalSeconds: number, withSeconds = false) {
  const h = Math.floor(totalSeconds / 3600) % 24
  const m = Math.floor(totalSeconds / 60) % 60
  const s = totalSeconds % 60
  return `${h % 12 || 12}:${String(m).padStart(2, '0')}${withSeconds ? `:${String(s).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`
}
const dayLabel = (day: number) => (day === TODAY ? 'Today' : `Nov ${day}`)
const scheduledLabel = (p: FixturePost) => (p.day == null || p.minutes == null ? 'Not scheduled' : `${dayLabel(p.day)}, ${formatClock(p.minutes * 60)}`)
const scheduledShort = (p: FixturePost) => (p.day == null || p.minutes == null ? 'Not scheduled' : `${dayLabel(p.day)} · ${formatClock(p.minutes * 60)}`)
const publishedLabel = (p: FixturePost, t: FixtureTarget) =>
  t.status !== 'published' || p.day == null || p.minutes == null ? null : `${dayLabel(p.day)}, ${formatClock((p.minutes + (t.publishedAfter ?? 1)) * 60)}`
/** §9.8 #7: authors are users, so the mock's "Lena Fischer" is the team's Lena Ortiz. */
const author = (name: string) => (name === 'Lena Fischer' ? 'Lena Ortiz' : name)

/** The mock's drawer `buildTimeline`, verbatim (author mapped per §9.8 #7). */
function mockTimeline(post: FixturePost, target: FixtureTarget): TimelineEvent[] {
  const platform = PLATFORM_LABEL[target.platform]!
  const created: TimelineEvent = { title: 'Created', meta: `${post.createdAt} · ${author(post.createdBy)}`, tone: 'done' }
  if (post.day == null || post.minutes == null) return [created, { title: 'Not scheduled yet', meta: 'Draft — pick a time to publish', tone: 'done' }]
  if (target.status === 'scheduled') return [created, { title: `Scheduled for ${scheduledLabel(post)}`, meta: `Media streams from Google Drive at publish time`, tone: 'done' }]
  const t = post.minutes * 60
  const run: TimelineEvent[] = [
    created,
    { title: 'Queued', meta: `Nov ${post.day}, ${formatClock(t - 30, true)}`, tone: 'done' },
    { title: 'Fetched file from Google Drive', meta: `${formatClock(t + 2, true)} · streamed, not stored`, tone: 'done' },
    { title: `Uploading to ${platform}`, meta: formatClock(t + 20, true), tone: 'info' },
  ]
  if (target.status === 'published') return [...run, { title: `Published on ${platform}`, meta: formatClock(t + (target.publishedAfter ?? 1) * 60 + 4, true), tone: 'success' }]
  const rejected: TimelineEvent[] = target.error ? [{ title: target.error.title, meta: `${formatClock(t + 65, true)} · ${target.error.code}`, tone: 'danger' }] : []
  if (target.status === 'failed') return [...run, ...rejected]
  if (target.status === 'processing') return [...run.slice(0, -1), { ...run[run.length - 1]!, meta: `${formatClock(t + 20, true)} · ${target.progress ?? 0}%` }]
  return [...run, ...rejected, { title: 'Cancelled', meta: `Just now · ${author(post.createdBy)}`, tone: 'done' }]
}

function mockCsv(f: MockFilters) {
  const rows = mockQuery(f).matching
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const lines = [
    ['Job ID', 'Post', 'Drive file', 'Platform', 'Account', 'Scheduled', 'Published at', 'Status', 'Error'],
    ...rows.map(({ post, t }) => [
      t.id,
      post.title,
      post.file,
      PLATFORM_LABEL[t.platform]!,
      HANDLE[accountOf(t)]!,
      scheduledLabel(post),
      publishedLabel(post, t) ?? '',
      STATUS_LABEL[t.status]!,
      t.status === 'failed' ? (t.error?.message ?? '') : '',
    ]),
  ]
  return { csv: lines.map((l) => l.map(esc).join(',')).join('\n'), count: rows.length }
}

/** Mock filters → API query string. */
function qs(f: Partial<MockFilters>) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(f)) if (v !== undefined) p.set(k, String(v))
  return p.toString()
}
const list = async (f: Partial<MockFilters> = {}, client: TestClient = maya): Promise<JobsPage> => {
  const res = await client.get(`/api/monitoring/jobs?${qs(f)}`)
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body as JobsPage
}
const shape = (page: JobsPage) => ({
  grouped: page.grouped,
  postIds: page.posts.map((p) => p.id),
  rowIds: page.rows.map((r) => r.targetId),
  counts: page.counts,
  totalPosts: page.totalPosts,
  totalTargets: page.totalTargets,
  page: page.page,
  pageCount: page.pageCount,
})
const norm = (f: Partial<MockFilters>): MockFilters => ({ range: 'nov-2025', page: 1, grouped: true, ...f })

/* ── Seed ───────────────────────────────────────────────────────────── */

describe('canonical posts seed', () => {
  it('64 posts / 182 targets with the Figma status split', async () => {
    expect(await e2e.prisma.post.count({ where: { workspaceId: 'ws_northwind' } })).toBe(64)
    expect(await e2e.prisma.publishTarget.count({ where: { workspaceId: 'ws_northwind' } })).toBe(182)
    const byStatus = await e2e.prisma.publishTarget.groupBy({ by: ['status'], _count: true })
    expect(Object.fromEntries(byStatus.map((r) => [r.status, r._count]))).toEqual({ scheduled: 36, processing: 2, published: 138, failed: 3, cancelled: 2, draft: 1 })
    // one `created` event per target, no armed jobs (frozen snapshot)
    expect(await e2e.prisma.targetEvent.count({ where: { type: 'created' } })).toBe(182)
    expect(await e2e.prisma.publishTarget.count({ where: { queueJobId: { not: null } } })).toBe(0)
  })

  it('seq continues after the seed for posts created later', async () => {
    const max = await e2e.prisma.post.aggregate({ _max: { seq: true } })
    expect(max._max.seq).toBe(64)
    const [{ next }] = await e2e.prisma.$queryRaw<{ next: bigint }[]>`SELECT nextval(pg_get_serial_sequence('posts', 'seq')) AS next`
    expect(Number(next)).toBe(65)
  })
})

/* ── #43 list: literal Figma figures ───────────────────────────────── */

describe('GET /api/monitoring/jobs — figures', () => {
  it('default view: tabs, page 1 (Figma rows), 8 pages, showing 8 of 64 posts · 182 targets', async () => {
    const page = await list()
    expect(page.counts).toEqual({ all: 182, scheduled: 36, processing: 2, published: 138, failed: 3, cancelled: 2, draft: 1 })
    expect(page.posts.map((p) => p.id)).toEqual(['post_spring', 'post_studio', 'post_store', 'post_seams', 'post_morning', 'post_autumn', 'post_holiday', 'post_bf'])
    expect({ totalPosts: page.totalPosts, totalTargets: page.totalTargets, page: page.page, pageCount: page.pageCount, grouped: page.grouped, rows: page.rows }).toEqual({
      totalPosts: 64,
      totalTargets: 182,
      page: 1,
      pageCount: 8,
      grouped: true,
      rows: [],
    })
  })

  it('page 1 rows carry the mock fields + ISO additions', async () => {
    const [spring, studio, , , morning, , holiday, bf] = (await list()).posts as JobPost[]
    expect(spring).toEqual({
      id: 'post_spring',
      title: 'Spring drop teaser',
      file: 'spring_drop_teaser_cut2.mp4',
      duration: '11:02',
      sizeMb: 1843,
      tone: 'berry',
      day: 19,
      minutes: 540,
      createdAt: 'Nov 18, 4:12 PM',
      createdBy: 'Maya Rahman',
      scheduledAt: '2025-11-19T14:00:00.000Z',
      createdAtIso: '2025-11-18T21:12:00.000Z',
      targets: [
        { id: 'job_3b7e10', account: 'acc_ig_studio', platform: 'instagram', status: 'published', publishedAfter: 1, publishedAt: '2025-11-19T14:01:00.000Z', accountHandle: '@northwind.studio', accountUrl: 'https://www.instagram.com/northwind.studio/' },
        {
          id: 'job_8f21c4',
          account: 'acc_tt_studio',
          platform: 'tiktok',
          status: 'failed',
          error: {
            title: 'Rejected by TikTok',
            message: 'Video exceeds TikTok’s 10 min limit',
            short: 'Video exceeds 10 min limit',
            detail: 'The video is 11:02 long. TikTok accepts videos up to 10:00 through the API.',
            code: 'ERR_DURATION_LIMIT',
            howToFix: 'Trim the file in Drive to under 10 minutes, or swap in a shorter cut, then retry. Other targets aren’t affected.',
            remedy: 'replace-media',
          },
          accountHandle: '@northwind.studio',
          accountUrl: 'https://www.tiktok.com/@northwind.studio',
        },
        { id: 'job_5c90d2', account: 'acc_fb_studio', platform: 'facebook', status: 'published', publishedAfter: 2, publishedAt: '2025-11-19T14:02:00.000Z', accountHandle: 'Northwind Studio', accountUrl: 'https://www.facebook.com/' },
      ],
    })
    expect(studio!.targets.map((t) => [t.id, t.status, t.progress])).toEqual([
      ['job_2e4a71', 'processing', 64],
      ['job_9a1f33', 'scheduled', undefined],
      ['job_4d6b08', 'scheduled', undefined],
    ])
    expect([studio!.day, studio!.minutes, studio!.file, studio!.duration, studio!.sizeMb]).toEqual([21, 750, 'studio_tour_60s.mov', '1:00', 248])
    // §9.8 #7: authors are users — "Lena Fischer" is the team's Lena Ortiz.
    expect(morning!.createdBy).toBe('Lena Ortiz')
    expect([holiday!.day, holiday!.minutes, holiday!.scheduledAt, holiday!.targets[0]!.status]).toEqual([null, null, null, 'draft'])
    expect(bf!.targets.map((t) => [t.status, t.cancelledFrom])).toEqual([
      ['cancelled', undefined],
      ['cancelled', undefined],
    ])
  })

  it('flat view: 16 rows per page, 12 pages, page 1 = the Figma jobs in order', async () => {
    const page = await list({ grouped: false })
    expect(page.rows.map((r) => r.targetId)).toEqual([
      'job_3b7e10', 'job_8f21c4', 'job_5c90d2', 'job_2e4a71', 'job_9a1f33', 'job_4d6b08', 'job_6a9e21', 'job_1f8c55',
      'job_7d1049', 'job_0c3d92', 'job_e81a47', 'job_b4f6e0', 'job_c7a2d8', 'job_d1e9b3', 'job_f20b6c', 'job_a95e17',
    ])
    expect(page.rows[0]!.post.id).toBe('post_spring')
    expect([page.posts, page.totalTargets, page.pageCount, page.grouped]).toEqual([[], 182, 12, false])
  })

  it.each([
    ['last-7', { all: 55, scheduled: 4, processing: 2, published: 45, failed: 2, cancelled: 2, draft: 0 }, 20, 3, 4],
    ['next-7', { all: 34, scheduled: 28, processing: 2, published: 4, failed: 0, cancelled: 0, draft: 0 }, 12, 2, 3],
    ['oct-2025', { all: 0, scheduled: 0, processing: 0, published: 0, failed: 0, cancelled: 0, draft: 0 }, 0, 1, 1],
  ] as const)('range %s', async (range, counts, posts, groupedPages, flatPages) => {
    const g = await list({ range })
    expect([g.counts, g.totalPosts, g.pageCount]).toEqual([counts, posts, groupedPages])
    expect((await list({ range, grouped: false })).pageCount).toBe(flatPages)
  })

  it('last-7 page 1', async () => {
    expect((await list({ range: 'last-7' })).posts.map((p) => p.id)).toEqual([
      'post_spring', 'post_studio', 'post_seams', 'post_morning', 'post_autumn', 'post_bf', 'post_black_friday_teaser_final', 'post_packaging_unboxing',
    ])
  })

  it.each([
    ['scheduled', 13, 36, 2, 3],
    ['processing', 2, 2, 1, 1],
    ['published', 48, 138, 6, 9],
    ['failed', 3, 3, 1, 1],
    ['cancelled', 1, 2, 1, 1],
    ['draft', 1, 1, 1, 1],
  ] as const)('status tab %s: %i posts / %i targets', async (status, posts, targets, groupedPages, flatPages) => {
    const g = await list({ status })
    expect([g.totalPosts, g.totalTargets, g.pageCount]).toEqual([posts, targets, groupedPages])
    // the tab counts don't depend on the selected status
    expect(g.counts.all).toBe(182)
    expect((await list({ status, grouped: false })).pageCount).toBe(flatPages)
  })

  it('failed tab lists the three failures', async () => {
    expect((await list({ status: 'failed' })).posts.map((p) => p.id)).toEqual(['post_spring', 'post_store', 'post_seams'])
  })

  it.each([
    ['tiktok', 47, 10, 0, 35, 1, 1, 0],
    ['instagram', 62, 12, 1, 47, 0, 1, 1],
    ['facebook', 44, 9, 0, 34, 1, 0, 0],
    ['youtube', 29, 5, 1, 22, 1, 0, 0],
  ] as const)('platform %s', async (platform, all, scheduled, processing, published, failed, cancelled, draft) => {
    expect((await list({ platform })).counts).toEqual({ all, scheduled, processing, published, failed, cancelled, draft })
  })

  it.each([
    ['acc_tt_studio', 47],
    ['acc_ig_studio', 36],
    ['acc_fb_studio', 44],
    ['acc_yt_studio', 29],
    ['acc_ig_shop', 26],
    // §9.8 #2: the account filter gains @lena.makes · Instagram, which has no targets.
    ['acc_ig_lena', 0],
    ['acc_nope', 0],
  ] as const)('account %s → %i targets', async (account, all) => {
    const page = await list({ account })
    expect(page.counts.all).toBe(all)
    expect(page.totalTargets).toBe(all)
  })

  it('search matches title or file name, case-insensitively', async () => {
    expect((await list({ q: 'teaser' })).counts).toEqual({ all: 14, scheduled: 3, processing: 1, published: 7, failed: 1, cancelled: 2, draft: 0 })
    expect((await list({ q: '.MOV' })).counts).toEqual({ all: 3, scheduled: 2, processing: 1, published: 0, failed: 0, cancelled: 0, draft: 0 })
    expect((await list({ q: '  Seams ep. 4 ' })).posts.map((p) => p.id)).toEqual(['post_seams'])
  })

  it('search treats % _ \\ as literal characters (REVIEW W6-1)', async () => {
    expect((await list({ q: '%' })).counts.all).toBe(0)
    expect((await list({ q: '\\' })).counts.all).toBe(0)
    expect((await list({ q: 'sp_ing' })).counts.all).toBe(0) // would match "spring" if _ were a wildcard
    expect((await list({ q: 'drop_teaser' })).posts.map((p) => p.id)).toEqual(['post_spring'])
  })

  it('page is clamped to [1, pageCount]', async () => {
    expect((await list({ page: 99 })).page).toBe(8)
    expect((await list({ page: 0 })).page).toBe(1)
    expect((await list({ page: -3, grouped: false })).page).toBe(1)
    const last = await list({ page: 8 })
    expect(last.posts.map((p) => p.id)).toEqual([
      'post_mood_board_walkthrough', 'post_fit_check_lena', 'post_inside_the_dye_lab', 'post_wool_sourcing_trip',
      'post_store_opening_teaser', 'post_sneak_peek_holiday_drop', 'post_thank_you_10k_followers', 'post_ironing_like_a_pro',
    ])
  })

  it('validation: bad range / status / page / grouped / q → 400', async () => {
    for (const q of ['range=nov-25', 'range=last-30', 'status=done', 'platform=x', 'page=abc', 'grouped=nope', `q=${'x'.repeat(201)}`, 'account=a%20b']) {
      const res = await maya.get(`/api/monitoring/jobs?${q}`)
      expect(res.status, q).toBe(400)
      expect(res.body.error.code).toBe('VALIDATION_FAILED')
    }
  })

  it('any month key works; the default range is the month of today', async () => {
    expect((await list({ range: 'dec-2025' })).counts.all).toBe(0)
    const res = await maya.get('/api/monitoring/jobs')
    expect(res.body.counts.all).toBe(182)
  })

  it('requires a session', async () => {
    expect((await e2e.anon.get('/api/monitoring/jobs')).status).toBe(401)
  })
})

/* ── #43 list: the oracle ──────────────────────────────────────────── */

describe('GET /api/monitoring/jobs — matches the mock for every filter', () => {
  const ranges = ['nov-2025', 'last-7', 'next-7', 'oct-2025']
  const statuses = [undefined, ...STATUS_TABS]

  it('every all-pages walk (grouped and flat) of the default view', async () => {
    for (const grouped of [true, false]) {
      for (let page = 1; page <= (grouped ? 8 : 12); page++) {
        const f = norm({ grouped, page })
        expect(shape(await list(f)), JSON.stringify(f)).toEqual(mockList(f))
      }
    }
  })

  it('range × status × grouping', async () => {
    for (const range of ranges)
      for (const status of statuses)
        for (const grouped of [true, false]) {
          const f = norm({ range, status, grouped })
          expect(shape(await list(f)), JSON.stringify(f)).toEqual(mockList(f))
        }
  })

  it('range × platform / account / search (+ status, page 2)', async () => {
    const extras: Partial<MockFilters>[] = [
      ...['tiktok', 'instagram', 'facebook', 'youtube'].map((platform) => ({ platform })),
      ...Object.values(ACCOUNT_ID).map((account) => ({ account })),
      { account: 'acc_ig_lena' },
      { platform: 'instagram', account: 'acc_ig_shop' },
      { platform: 'tiktok', account: 'acc_ig_shop' },
      ...['teaser', 'TOUR', 'founders', '.mov', 'mp4', '_', 'thank you, 10k', 'Lena', 'zzz'].map((q) => ({ q })),
      { q: 'tips', status: 'published' as const },
      { platform: 'instagram', status: 'scheduled' as const, page: 2 },
      { account: 'acc_tt_studio', grouped: false, page: 2 },
    ]
    for (const range of ranges)
      for (const extra of extras) {
        const f = norm({ range, ...extra })
        expect(shape(await list(f)), JSON.stringify(f)).toEqual(mockList(f))
      }
  })

  it('every post DTO keeps the mock’s fields (all 64 posts)', async () => {
    const lenaOrtiz = (name: string) => (name === 'Lena Fischer' ? 'Lena Ortiz' : name)
    const seen: JobPost[] = []
    for (let page = 1; page <= 8; page++) seen.push(...(await list({ page })).posts)
    expect(seen).toHaveLength(64)
    for (const [i, api] of seen.entries()) {
      const mock = FIXTURE[i]!
      expect(
        { id: api.id, title: api.title, file: api.file, duration: api.duration, sizeMb: api.sizeMb, tone: api.tone, day: api.day, minutes: api.minutes, createdAt: api.createdAt, createdBy: api.createdBy },
        mock.id,
      ).toEqual({ id: mock.id, title: mock.title, file: mock.file, duration: mock.duration, sizeMb: mock.sizeMb, tone: mock.tone, day: mock.day, minutes: mock.minutes, createdAt: mock.createdAt, createdBy: lenaOrtiz(mock.createdBy) })
      expect(
        api.targets.map((t) => ({ id: t.id, account: t.account, platform: t.platform, status: t.status, publishedAfter: t.publishedAfter, progress: t.progress, error: t.error, handle: t.accountHandle, url: t.accountUrl })),
        mock.id,
      ).toEqual(
        mock.targets.map((t) => ({
          id: t.id,
          account: accountOf(t),
          platform: t.platform,
          status: t.status,
          publishedAfter: t.status === 'published' ? (t.publishedAfter ?? 1) : undefined,
          progress: t.progress,
          error: t.error,
          handle: HANDLE[accountOf(t)],
          url: URL_OF[accountOf(t)],
        })),
      )
    }
  })
})

/* ── #49 detail ────────────────────────────────────────────────────── */

describe('GET /api/monitoring/jobs/:jobId', () => {
  it('returns the post focused on the job', async () => {
    const res = await maya.get('/api/monitoring/jobs/job_8f21c4')
    expect(res.status).toBe(200)
    expect(res.body.focusId).toBe('job_8f21c4')
    expect(res.body.post.id).toBe('post_spring')
    expect(res.body.post.targets).toHaveLength(3)
    const processing = await maya.get('/api/monitoring/jobs/job_256942')
    expect(processing.body.post).toMatchObject({ id: 'post_black_friday_teaser_final', day: 21, minutes: 735, createdAt: 'Nov 18, 10:40 AM', createdBy: 'Daniel Okafor' })
    expect(processing.body.post.targets.map((t: { status: string; progress?: number }) => [t.status, t.progress])).toEqual([
      ['published', undefined],
      ['processing', 22],
      ['published', undefined],
    ])
  })

  it('unknown job → 404 with the drawer’s message', async () => {
    const res = await maya.get('/api/monitoring/jobs/job_nope')
    expect(res.status).toBe(404)
    expect(res.body.error).toEqual({ code: 'NOT_FOUND', message: 'No publishing job with id “job_nope”.', details: {} })
  })

  it('malformed id → 400', async () => {
    expect((await maya.get('/api/monitoring/jobs/job%24x')).status).toBe(400)
  })

  it('drawer / table / card strings built from the API match the mock for all 182 jobs', async () => {
    // What the web renders: shared helpers over the DTO, in the workspace zone, "today" from the server clock.
    const tz = 'America/New_York'
    const today = '2025-11-21'
    let checked = 0
    for (const post of FIXTURE) {
      for (const target of post.targets) {
        const res = await maya.get(`/api/monitoring/jobs/${target.id}`)
        expect(res.status, target.id).toBe(200)
        const { post: dto, focusId } = res.body as { post: JobPost; focusId: string }
        const job = dto.targets.find((t) => t.id === focusId)!
        expect(
          {
            header: dto.day == null ? 'Draft' : `Scheduled ${scheduledLabelAt(dto.scheduledAt, tz, today)} · by ${dto.createdBy}`,
            mobile: scheduledLabelAt(dto.scheduledAt, tz, today, ' · '),
            published: job.status === 'published' ? publishedLabelAt(job.publishedAt, tz, today) : null,
            timeline: buildTimeline(dto, job, tz, today),
          },
          target.id,
        ).toEqual({
          header: post.day == null ? 'Draft' : `Scheduled ${scheduledLabel(post)} · by ${author(post.createdBy)}`,
          mobile: scheduledShort(post),
          published: publishedLabel(post, target),
          timeline: mockTimeline(post, target),
        })
        checked++
      }
    }
    expect(checked).toBe(182)
  })

  it('drawer strings after a retry and a cancel (optimistic states the server now returns)', async () => {
    await e2e.reset()
    maya = await e2e.login('usr_maya')
    try {
      await maya.post('/api/monitoring/jobs/retry', { ids: ['job_8f21c4'] })
      await maya.post('/api/monitoring/jobs/cancel', { ids: ['job_9a1f33'] })
      const tz = 'America/New_York'
      const today = '2025-11-21'
      const spring = (await maya.get('/api/monitoring/jobs/job_8f21c4')).body as { post: JobPost }
      expect(buildTimeline(spring.post, spring.post.targets[1]!, tz, today).slice(-3)).toEqual([
        { title: 'Rejected by TikTok', meta: '9:01:05 AM · ERR_DURATION_LIMIT', tone: 'danger' },
        { title: 'Retry requested', meta: 'Just now · Maya Rahman', tone: 'done' },
        { title: 'Queued', meta: 'Waiting for an upload slot', tone: 'info' },
      ])
      const studio = (await maya.get('/api/monitoring/jobs/job_9a1f33')).body as { post: JobPost }
      expect(buildTimeline(studio.post, studio.post.targets[1]!, tz, today)).toEqual([
        { title: 'Created', meta: 'Nov 20, 10:05 AM · Maya Rahman', tone: 'done' },
        { title: 'Cancelled', meta: 'Just now · Maya Rahman', tone: 'done' },
      ])
    } finally {
      await e2e.reset()
      maya = await e2e.login('usr_maya')
    }
  })
})

/* ── #47 failed count ──────────────────────────────────────────────── */

describe('GET /api/monitoring/jobs/failed-count', () => {
  it('3 (sidebar badge)', async () => {
    const res = await maya.get('/api/monitoring/jobs/failed-count')
    expect([res.status, res.body]).toEqual([200, { count: 3 }])
  })
})

/* ── #48 export ────────────────────────────────────────────────────── */

describe('GET /api/monitoring/jobs/export', () => {
  it('182 rows, headers, and the mock’s exact bytes', async () => {
    const res = await maya.get('/api/monitoring/jobs/export?range=nov-2025&grouped=true&page=3')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8')
    expect(res.headers['content-disposition']).toBe('attachment; filename=relay-post-monitoring.csv')
    expect(res.headers['x-total-count']).toBe('182')
    const { csv, count } = mockCsv(norm({}))
    expect(count).toBe(182)
    expect(res.text).toBe(csv)
    const lines = res.text.split('\n')
    expect(lines).toHaveLength(183)
    expect(lines[0]).toBe('Job ID,Post,Drive file,Platform,Account,Scheduled,Published at,Status,Error')
    expect(lines[1]).toBe('job_3b7e10,Spring drop teaser,spring_drop_teaser_cut2.mp4,Instagram,@northwind.studio,"Nov 19, 9:00 AM","Nov 19, 9:01 AM",Published,')
    expect(lines[2]).toBe('job_8f21c4,Spring drop teaser,spring_drop_teaser_cut2.mp4,TikTok,@northwind.studio,"Nov 19, 9:00 AM",,Failed,Video exceeds TikTok’s 10 min limit')
    expect(lines[4]).toBe('job_2e4a71,Studio tour — 60s cut,studio_tour_60s.mov,YouTube,Northwind Studio,"Today, 12:30 PM",,Processing,')
    expect(lines).toContain('job_d1e9b3,Holiday gift guide,holiday_gift_guide_9x16.mp4,Instagram,@northwind.studio,Not scheduled,,Draft,')
    expect(res.text.endsWith('\n')).toBe(false)
    expect(res.text.charCodeAt(0)).not.toBe(0xfeff)
  })

  it.each([
    { status: 'failed' as const },
    { range: 'last-7' },
    { platform: 'youtube', range: 'next-7' },
    { account: 'acc_ig_shop', status: 'published' as const },
    { q: 'thank you, 10k' },
    { range: 'oct-2025' },
  ])('filters %o match the mock', async (f) => {
    const res = await maya.get(`/api/monitoring/jobs/export?${qs(f)}`)
    const { csv, count } = mockCsv(norm(f))
    expect(res.headers['x-total-count']).toBe(String(count))
    expect(res.text).toBe(csv)
  })

  it('quotes commas/quotes/newlines and defuses formula-like titles (REVIEW W6-2)', async () => {
    await fixturePost(e2e.prisma, {
      id: 'post_fx_csv',
      title: '=HYPERLINK("http://x", "a, b")',
      targets: [{ id: 'job_fx_csv1', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'draft' }],
    })
    try {
      const res = await maya.get('/api/monitoring/jobs/export?status=draft&q=hyperlink')
      expect(res.text.split('\n')[1]).toBe(`job_fx_csv1,"'=HYPERLINK(""http://x"", ""a, b"")",post_fx_csv.mp4,TikTok,@northwind.studio,Not scheduled,,Draft,`)
    } finally {
      await e2e.prisma.post.delete({ where: { id: 'post_fx_csv' } })
    }
  })
})

/* ── #44–#46 actions ───────────────────────────────────────────────── */

describe('retry / cancel / restore', () => {
  beforeEach(async () => {
    await e2e.reset()
    maya = await e2e.login('usr_maya')
  })

  it('retry a failed job: Outcome, tab counts and badge move (failed 3 → 2)', async () => {
    const res = await maya.post('/api/monitoring/jobs/retry', { ids: ['job_8f21c4'] })
    expect([res.status, res.body]).toEqual([200, { changed: [{ id: 'job_8f21c4', title: 'Spring drop teaser', platform: 'tiktok' }] }])
    const page = await list()
    expect(page.counts).toMatchObject({ failed: 2, processing: 3, all: 182 })
    const target = page.posts[0]!.targets.find((t) => t.id === 'job_8f21c4')!
    expect(target).toMatchObject({ status: 'processing', progress: 0, retried: true, error: jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }) })
    expect((await maya.get('/api/monitoring/jobs/failed-count')).body).toEqual({ count: 2 })
    // already retried → nothing changes
    expect((await maya.post('/api/monitoring/jobs/retry', { ids: ['job_8f21c4'] })).body).toEqual({ changed: [] })
  })

  it('bulk retry of a mixed selection only changes failed targets, in request order', async () => {
    const res = await maya.post('/api/monitoring/jobs/retry', { ids: ['job_7d1049', 'job_3b7e10', 'job_6a9e21', 'job_nope'] })
    expect(res.body).toEqual({
      changed: [
        { id: 'job_7d1049', title: 'Behind the seams ep. 4', platform: 'youtube' },
        { id: 'job_6a9e21', title: 'Store opening recap', platform: 'facebook' },
      ],
    })
    expect((await list()).counts).toMatchObject({ failed: 1, processing: 4 })
  })

  it('cancel two scheduled targets, then Undo restores them', async () => {
    const cancel = await maya.post('/api/monitoring/jobs/cancel', { ids: ['job_9a1f33', 'job_4d6b08'] })
    expect(cancel.body).toEqual({
      changed: [
        { id: 'job_9a1f33', title: 'Studio tour — 60s cut', platform: 'facebook' },
        { id: 'job_4d6b08', title: 'Studio tour — 60s cut', platform: 'tiktok' },
      ],
    })
    let page = await list()
    expect(page.counts).toMatchObject({ scheduled: 34, cancelled: 4, all: 182 })
    expect(page.posts[1]!.targets.map((t) => [t.status, t.cancelledFrom])).toEqual([
      ['processing', undefined],
      ['cancelled', 'scheduled'],
      ['cancelled', 'scheduled'],
    ])
    const restore = await maya.post('/api/monitoring/jobs/restore', { ids: ['job_9a1f33', 'job_4d6b08'] })
    expect(restore.status).toBe(200)
    expect(restore.body.changed.map((c: { id: string }) => c.id)).toEqual(['job_9a1f33', 'job_4d6b08'])
    page = await list()
    expect(page.counts).toEqual({ all: 182, scheduled: 36, processing: 2, published: 138, failed: 3, cancelled: 2, draft: 1 })
    expect(page.posts[1]!.targets.map((t) => t.status)).toEqual(['processing', 'scheduled', 'scheduled'])
  })

  it('cancel a processing upload and a failed target; restore brings processing back as a new attempt', async () => {
    const out = await maya.post('/api/monitoring/jobs/cancel', { ids: ['job_2e4a71', 'job_8f21c4', 'job_3b7e10'] })
    expect(out.body.changed.map((c: { id: string }) => c.id)).toEqual(['job_2e4a71', 'job_8f21c4'])
    expect((await list()).counts).toMatchObject({ processing: 1, failed: 2, cancelled: 4, published: 138 })
    expect((await maya.get('/api/monitoring/jobs/failed-count')).body).toEqual({ count: 2 })
    await maya.post('/api/monitoring/jobs/restore', { ids: ['job_2e4a71', 'job_8f21c4'] })
    const after = await e2e.prisma.publishTarget.findMany({ where: { id: { in: ['job_2e4a71', 'job_8f21c4'] } }, orderBy: { id: 'asc' } })
    expect(after.map((t) => [t.id, t.status, t.attempt, t.cancelledFrom])).toEqual([
      ['job_2e4a71', 'processing', 1, null],
      ['job_8f21c4', 'failed', 0, null],
    ])
  })

  it('seeded cancelled targets without cancelledFrom cannot be restored', async () => {
    expect((await maya.post('/api/monitoring/jobs/restore', { ids: ['job_f20b6c'] })).body).toEqual({ changed: [] })
  })

  it('body validation: ids must be 1–500 valid ids', async () => {
    for (const body of [{}, { ids: [] }, { ids: ['job x'] }, { ids: Array.from({ length: 501 }, (_, i) => `job_${i}`) }]) {
      const res = await maya.post('/api/monitoring/jobs/cancel', body)
      expect(res.status).toBe(400)
      expect(res.body.error.code).toBe('VALIDATION_FAILED')
    }
  })

  it('viewers can read but not act (403)', async () => {
    const jonas = await e2e.login('usr_jonas')
    expect((await jonas.get('/api/monitoring/jobs')).status).toBe(200)
    expect((await jonas.get('/api/monitoring/jobs/job_8f21c4')).status).toBe(200)
    for (const action of ['retry', 'cancel', 'restore']) {
      const res = await jonas.post(`/api/monitoring/jobs/${action}`, { ids: ['job_8f21c4'] })
      expect(res.status, action).toBe(403)
    }
    expect((await list()).counts.failed).toBe(3)
  })

  it('restricted editors only act on accounts they can access', async () => {
    // Lena: acc_tt_lena, acc_ig_lena, acc_ig_studio, acc_tt_studio
    const lena = await e2e.login('usr_lena')
    const res = await lena.post('/api/monitoring/jobs/retry', { ids: ['job_6a9e21', 'job_7d1049', 'job_8f21c4'] })
    expect(res.body).toEqual({ changed: [{ id: 'job_8f21c4', title: 'Spring drop teaser', platform: 'tiktok' }] })
  })
})

/* ── Deleted posts and tenancy ─────────────────────────────────────── */

describe('deleted posts and other workspaces', () => {
  beforeEach(async () => {
    await e2e.reset()
    maya = await e2e.login('usr_maya')
  })

  it('a deleted post disappears from lists, counts, the badge, the CSV and the drawer', async () => {
    await e2e.prisma.post.update({ where: { id: 'post_spring' }, data: { deletedAt: new Date('2025-11-21T15:00:00Z') } })
    const page = await list()
    expect(page.counts).toMatchObject({ all: 179, failed: 2, published: 136 })
    expect(page.posts[0]!.id).toBe('post_studio')
    expect((await maya.get('/api/monitoring/jobs/failed-count')).body).toEqual({ count: 2 })
    expect((await maya.get('/api/monitoring/jobs/export')).headers['x-total-count']).toBe('179')
    expect((await maya.get('/api/monitoring/jobs/job_8f21c4')).status).toBe(404)
    expect((await maya.post('/api/monitoring/jobs/retry', { ids: ['job_8f21c4'] })).body).toEqual({ changed: [] })
  })

  it('another workspace sees none of it', async () => {
    const other = await e2e.login('usr_other')
    const page = await list({}, other)
    expect(page.counts.all).toBe(0)
    expect([page.posts, page.totalPosts, page.pageCount]).toEqual([[], 0, 1])
    expect((await other.get('/api/monitoring/jobs/failed-count')).body).toEqual({ count: 0 })
    expect((await other.get('/api/monitoring/jobs/job_8f21c4')).status).toBe(404)
    expect((await other.get('/api/monitoring/jobs/export')).text).toBe('Job ID,Post,Drive file,Platform,Account,Scheduled,Published at,Status,Error')
    for (const action of ['retry', 'cancel']) {
      expect((await other.post(`/api/monitoring/jobs/${action}`, { ids: ['job_8f21c4', 'job_9a1f33'] })).body).toEqual({ changed: [] })
    }
    expect((await list()).counts).toMatchObject({ failed: 3, scheduled: 36 })
  })
})
