import { afterEach, describe, expect, it, vi } from 'vitest'
import { MetaInsightsProvider } from '../../providers/live/meta/insights.live.js'
import { TikTokInsightsProvider } from '../../providers/live/tiktok/insights.live.js'
import { YouTubeInsightsProvider } from '../../providers/live/youtube/insights.live.js'
import { ProviderError } from '../../providers/provider-errors.js'
import type { AccountCreds, ProviderDeps } from '../../providers/provider.types.js'
import { contentLookbackStart, dailyFromPosts, keptPosts, LISTING_START, listingCoveredFrom, mergeDaily, RECENT_POSTS_KEPT, type InsightsPostRow } from './insights-batch.js'
import { isGraphObjectMissing } from '../../providers/live/meta/insights.live.js'

const TODAY = '2025-11-21'
const deps = { cfg: { env: { META_GRAPH_VERSION: 'v24.0' } }, clock: { today: () => TODAY } } as unknown as ProviderDeps

const creds = (over: Partial<AccountCreds> = {}): AccountCreds => ({
  id: 'acc_live',
  workspaceId: 'ws_live',
  platform: 'tiktok',
  externalId: 'ext_1',
  name: 'Live account',
  accessToken: async () => 'tok',
  meta: {},
  sandbox: {},
  ...over,
})

type Route = { match: RegExp; status?: number; body: unknown }
/** Routes `fetch` by URL; records every call. */
function mockFetch(routes: Route[]) {
  const calls: { url: string; init?: RequestInit }[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    const route = routes.find((r) => r.match.test(url))
    if (!route) return new Response('not mocked', { status: 404 })
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200, headers: { 'content-type': 'application/json' } })
  })
  return calls
}

afterEach(() => {
  vi.restoreAllMocks()
})

const post = (day: string, views: number, extra: Partial<InsightsPostRow> = {}): InsightsPostRow => ({
  externalPostId: `p_${day}_${views}`,
  accountId: 'acc_live',
  publishedOn: day,
  views,
  likes: 10,
  comments: 2,
  shares: 1,
  saves: null,
  reach: null,
  ...extra,
})

describe('insights batch helpers', () => {
  it('contentLookbackStart covers the 90-day window, or more for a backfill', () => {
    expect(contentLookbackStart('2025-11-18', TODAY)).toBe('2025-08-24')
    expect(contentLookbackStart('2025-05-26', TODAY)).toBe('2025-05-26')
  })

  it('listingCoveredFrom: everything when the listing ended, else the day after its oldest row', () => {
    expect(listingCoveredFrom([], true)).toBe(LISTING_START)
    expect(listingCoveredFrom(['2025-11-20', '2025-10-02'], true)).toBe(LISTING_START)
    expect(listingCoveredFrom(['2025-11-20', '2025-10-02'], false)).toBe('2025-10-03')
    expect(listingCoveredFrom([], false)).toBeUndefined()
  })

  it('keptPosts: every post of the range plus the newest ones overall, newest first, none after today', () => {
    const old = Array.from({ length: RECENT_POSTS_KEPT + 5 }, (_, i) => post(`2024-0${1 + (i % 9)}-${String(10 + i).padStart(2, '0')}`, i))
    const recent = [post('2025-09-01', 1), post('2025-11-20', 2)]
    const kept = keptPosts([...old, ...recent, post('2025-11-22', 3)], '2025-08-24', TODAY)
    expect(kept).toHaveLength(RECENT_POSTS_KEPT)
    expect(kept.slice(0, 2).map((p) => p.publishedOn)).toEqual(['2025-11-20', '2025-09-01'])
    expect(kept.map((p) => p.publishedOn)).toEqual([...kept.map((p) => p.publishedOn)].sort().reverse())
    // A busy account keeps its whole range even past the count.
    const busy = Array.from({ length: 30 }, (_, i) => post(`2025-10-${String(1 + i).padStart(2, '0')}`, i))
    expect(keptPosts([...busy, post('2024-01-01', 9)], '2025-08-24', TODAY)).toHaveLength(30)
  })

  it('isGraphObjectMissing: only Graph 100/33 (deleted object), not other 100s', () => {
    const graph = (error: object) => new ProviderError('ERR_PLATFORM_REJECTED', false, {}, 400, JSON.stringify({ error }))
    expect(isGraphObjectMissing(graph({ message: 'Object with ID x does not exist', code: 100, error_subcode: 33 }))).toBe(true)
    expect(isGraphObjectMissing(graph({ message: 'metric invalid', code: 100 }))).toBe(false)
    expect(isGraphObjectMissing(graph({ message: 'expired', code: 190 }))).toBe(false)
  })

  it('dailyFromPosts attributes lifetime counts to the publish day and zero-fills the range', () => {
    const rows = dailyFromPosts('acc_live', [post('2025-11-19', 100), post('2025-11-19', 50, { saves: 4, reach: 90 }), post('2025-11-21', 7), post('2025-10-01', 999)], '2025-11-18', TODAY)
    expect(rows.map((r) => r.date)).toEqual(['2025-11-18', '2025-11-19', '2025-11-20', '2025-11-21'])
    expect(rows[0]).toMatchObject({ views: 0, engagements: 0, published: 0, likes: 0, shares: null, saves: null, reach: null })
    expect(rows[1]).toMatchObject({ views: 150, engagements: 26, published: 2, likes: 20, comments: 4, shares: 2, saves: 4, reach: 90 })
    expect(rows[3]).toMatchObject({ views: 7, published: 1 })
    expect(dailyFromPosts('acc_live', [post('2025-10-01', 1)], '2025-11-18', TODAY)).toEqual([])
  })

  it('mergeDaily sums rows of the same day and keeps nulls only when every part is null', () => {
    const a = { accountId: 'a', date: '2025-11-20', views: 1, engagements: 1, published: 0, failed: 0, likes: null, reach: 5 }
    const b = { accountId: 'a', date: '2025-11-20', views: 2, engagements: 3, published: 1, failed: 0, likes: 4, reach: null }
    const c = { accountId: 'a', date: '2025-11-19', views: 9, engagements: 0, published: 0, failed: 0 }
    expect(mergeDaily([a, b, c])).toEqual([c, { accountId: 'a', date: '2025-11-20', views: 3, engagements: 4, published: 1, failed: 0, likes: 4, comments: null, shares: null, saves: null, reach: 5 }])
  })
})

describe('YouTubeInsightsProvider (live)', () => {
  it('reads the daily Analytics report and the lifetime counts of recent uploads', async () => {
    const calls = mockFetch([
      {
        match: /youtubeanalytics\.googleapis\.com\/v2\/reports/,
        body: {
          columnHeaders: [{ name: 'day' }, { name: 'views' }, { name: 'likes' }, { name: 'comments' }, { name: 'shares' }],
          rows: [
            ['2025-11-18', 1200, 40, 5, 3],
            ['2025-11-19', 900, 30, 2, 1],
          ],
        },
      },
      {
        match: /\/youtube\/v3\/playlistItems/,
        body: {
          items: [
            { contentDetails: { videoId: 'v_new', videoPublishedAt: '2025-11-19T14:00:00Z' } },
            { contentDetails: { videoId: 'v_old', videoPublishedAt: '2025-01-02T10:00:00Z' } },
          ],
          nextPageToken: 'never-read',
        },
      },
      { match: /\/youtube\/v3\/videos/, body: { items: [{ id: 'v_new', snippet: { title: 'Studio tour', publishedAt: '2025-11-19T14:00:00Z', thumbnails: { default: { url: 'https://i.ytimg.com/vi/v_new/default.jpg' }, medium: { url: 'https://i.ytimg.com/vi/v_new/mqdefault.jpg' } } }, statistics: { viewCount: '5400', likeCount: '310', commentCount: '12' } }] } },
    ])
    const batch = await new YouTubeInsightsProvider('youtube', deps).sync(creds({ platform: 'youtube', meta: { uploadsPlaylistId: 'UU_1' } }), '2025-11-18')
    expect(batch.daily).toEqual([
      { accountId: 'acc_live', date: '2025-11-18', views: 1200, engagements: 48, published: 0, failed: 0, likes: 40, comments: 5, shares: 3, saves: null, reach: null },
      { accountId: 'acc_live', date: '2025-11-19', views: 900, engagements: 33, published: 0, failed: 0, likes: 30, comments: 2, shares: 1, saves: null, reach: null },
    ])
    expect(batch.posts).toEqual([{ externalPostId: 'v_new', accountId: 'acc_live', publishedOn: '2025-11-19', title: 'Studio tour', thumbnailUrl: 'https://i.ytimg.com/vi/v_new/mqdefault.jpg', views: 5400, likes: 310, comments: 12, shares: null, saves: null, reach: null }])
    const report = new URL(calls[0]!.url)
    expect(Object.fromEntries(report.searchParams)).toMatchObject({ ids: 'channel==MINE', startDate: '2025-11-18', endDate: TODAY, dimensions: 'day', metrics: 'views,likes,comments,shares' })
    expect(calls.map((c) => new Headers(c.init?.headers).get('authorization'))).toEqual(calls.map(() => 'Bearer tok'))
    // Paging stopped at the first upload older than the lookback.
    expect(calls.filter((c) => c.url.includes('playlistItems'))).toHaveLength(1)
    expect(new URL(calls.at(-1)!.url).searchParams.get('id')).toBe('v_new,v_old')
    // `v_old` is kept (one of the newest uploads) but `videos.list` no longer returns it: not listed, so it is hidden.
    expect(batch.listed).toEqual(['v_new'])
    expect(batch.coveredFrom).toBe('2025-01-03')
  })

  it('a 401 from Google means the account must reconnect', async () => {
    mockFetch([{ match: /youtubeanalytics/, status: 401, body: { error: { message: 'Invalid Credentials' } } }])
    await expect(new YouTubeInsightsProvider('youtube', deps).sync(creds({ platform: 'youtube' }), '2025-11-18')).rejects.toMatchObject({ code: 'ERR_REAUTH_REQUIRED', providerStatus: 401 })
  })
})

describe('TikTokInsightsProvider (live)', () => {
  const epoch = (iso: string) => Date.parse(iso) / 1000

  it('pages video/list until videos are older than the lookback', async () => {
    let page = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      page++
      const body =
        page === 1
          ? { data: { videos: [{ id: 't1', title: 'Fabric care', create_time: epoch('2025-11-20T18:00:00Z'), cover_image_url: 'https://p16-sign.tiktokcdn.com/t1.jpeg', view_count: 1000, like_count: 80, comment_count: 6, share_count: 4 }], cursor: 111, has_more: true }, error: { code: 'ok' } }
          : { data: { videos: [{ id: 't0', create_time: epoch('2025-01-01T00:00:00Z'), view_count: 5 }], cursor: 222, has_more: true }, error: { code: 'ok' } }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const batch = await new TikTokInsightsProvider('tiktok', deps).sync(creds(), '2025-11-18')
    expect(page).toBe(2)
    expect(batch.coveredFrom).toBe('2025-01-02')
    expect(batch.listed).toEqual(['t1', 't0'])
    expect(batch.posts.map((p) => [p.externalPostId, p.publishedOn, p.views])).toEqual([
      ['t1', '2025-11-20', 1000],
      ['t0', '2025-01-01', 5],
    ])
    expect(batch.posts[0]).toEqual({ externalPostId: 't1', accountId: 'acc_live', publishedOn: '2025-11-20', title: 'Fabric care', thumbnailUrl: 'https://p16-sign.tiktokcdn.com/t1.jpeg', views: 1000, likes: 80, comments: 6, shares: 4, saves: null, reach: null })
    expect(batch.daily).toHaveLength(90)
    expect(batch.daily.find((d) => d.date === '2025-11-20')).toMatchObject({ views: 1000, engagements: 90, published: 1 })
  })

  it('maps an invalid-token envelope to reauth', async () => {
    mockFetch([{ match: /video\/list/, body: { data: {}, error: { code: 'access_token_invalid', message: 'The access token is invalid' } } }])
    await expect(new TikTokInsightsProvider('tiktok', deps).sync(creds(), '2025-11-18')).rejects.toMatchObject({ code: 'ERR_REAUTH_REQUIRED' })
  })
})

describe('MetaInsightsProvider (live)', () => {
  it('Instagram: media fields + insights, falling back when a metric is unknown (error 100)', async () => {
    const calls = mockFetch([
      { match: /\/ig_1\/media\?/, body: { data: [{ id: 'm1', caption: 'Night shoot\nmore', timestamp: '2025-11-19T21:00:00+0000', media_type: 'VIDEO', media_url: 'https://scontent.cdninstagram.com/m1.mp4', thumbnail_url: 'https://scontent.cdninstagram.com/m1.jpg', like_count: 50, comments_count: 3 }] } },
      { match: /\/m1\/insights\?metric=views/, status: 400, body: { error: { message: 'metric invalid', code: 100 } } },
      { match: /\/m1\/insights\?metric=impressions/, body: { data: [{ name: 'impressions', values: [{ value: 700 }] }, { name: 'reach', values: [{ value: 500 }] }, { name: 'saved', values: [{ value: 9 }] }] } },
    ])
    const batch = await new MetaInsightsProvider('instagram', deps).sync(creds({ platform: 'instagram', externalId: 'ig_1' }), '2025-11-18')
    expect(batch.posts).toEqual([{ externalPostId: 'm1', accountId: 'acc_live', publishedOn: '2025-11-19', title: 'Night shoot', thumbnailUrl: 'https://scontent.cdninstagram.com/m1.jpg', views: 700, likes: 50, comments: 3, shares: null, saves: 9, reach: 500 }])
    expect(calls.some((c) => c.url.startsWith('https://graph.facebook.com/v24.0/ig_1/media?'))).toBe(true)
    // One page, no `paging.next`: the listing is the whole account, so a stored post missing from it was deleted.
    expect(batch.coveredFrom).toBe(LISTING_START)
  })

  it('Facebook: published posts + post insights; an expired token (190) means reconnect', async () => {
    const calls = mockFetch([
      { match: /\/page_1\/published_posts/, body: { data: [{ id: 'page_1_9', message: 'Store opening', created_time: '2025-11-18T16:00:00+0000', full_picture: 'https://scontent.xx.fbcdn.net/p9.jpg', shares: { count: 4 }, reactions: { summary: { total_count: 60 } }, comments: { summary: { total_count: 5 } } }] } },
      { match: /\/page_1_9\/insights/, body: { data: [{ name: 'post_media_view', values: [{ value: 2400 }] }, { name: 'post_total_media_view_unique', values: [{ value: 1800 }] }] } },
    ])
    const batch = await new MetaInsightsProvider('facebook', deps).sync(creds({ platform: 'facebook', externalId: 'page_1' }), '2025-11-18')
    expect(batch.posts).toEqual([{ externalPostId: 'page_1_9', accountId: 'acc_live', publishedOn: '2025-11-18', title: 'Store opening', thumbnailUrl: 'https://scontent.xx.fbcdn.net/p9.jpg', views: 2400, likes: 60, comments: 5, shares: 4, saves: null, reach: 1800 }])
    expect(batch.daily.find((d) => d.date === '2025-11-18')).toMatchObject({ views: 2400, engagements: 69, published: 1, reach: 1800 })
    // No `since`: the newest posts are read even when older than the range.
    expect(new URL(calls[0]!.url).searchParams.has('since')).toBe(false)
    expect(new URL(calls[0]!.url).searchParams.get('fields')).toContain('full_picture')

    vi.restoreAllMocks()
    mockFetch([{ match: /published_posts/, status: 400, body: { error: { message: 'Error validating access token', code: 190 } } }])
    const err = await new MetaInsightsProvider('facebook', deps).sync(creds({ platform: 'facebook', externalId: 'page_1' }), '2025-11-18').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ProviderError)
    expect(err).toMatchObject({ code: 'ERR_REAUTH_REQUIRED' })
  })
})
