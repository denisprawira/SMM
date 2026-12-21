import type { Platform } from '@smm/shared'
import { contentLookbackStart, count, keptPosts, listingCoveredFrom, utcDay, type InsightsDailyRow, type InsightsPostRow, type RichInsightsBatch } from '../../../modules/analytics/insights-batch.js'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, InsightsProvider, ProviderDeps } from '../../provider.types.js'
import { httpJson } from '../http.js'

const ANALYTICS_URL = 'https://youtubeanalytics.googleapis.com/v2/reports'
const DATA_API = 'https://www.googleapis.com/youtube/v3'
/** Upper bound on uploads read per sync (50 per page). */
const MAX_UPLOAD_PAGES = 10

type Report = { columnHeaders?: { name: string }[]; rows?: (string | number)[][] }
type PlaylistItems = { items?: { contentDetails?: { videoId?: string; videoPublishedAt?: string } }[]; nextPageToken?: string }
type Videos = { items?: { id: string; snippet?: { title?: string; publishedAt?: string; thumbnails?: Partial<Record<'default' | 'medium' | 'high', { url?: string }>> }; statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } }[] }
type Channels = { items?: { contentDetails?: { relatedPlaylists?: { uploads?: string } } }[] }

/** YouTube Analytics `reports.query` (dimensions=day) → daily rows. Reach and saves are not reported by YouTube. */
export function youtubeDailyFromReport(accountId: string, report: Report): InsightsDailyRow[] {
  const cols = (report.columnHeaders ?? []).map((c) => c.name)
  const at = (name: string) => cols.indexOf(name)
  const [day, views, likes, comments, shares] = ['day', 'views', 'likes', 'comments', 'shares'].map(at)
  if (day === undefined || day < 0) return []
  return (report.rows ?? []).map((r) => {
    const v = (i: number | undefined) => (i === undefined || i < 0 ? 0 : count(r[i]))
    const row = { likes: v(likes), comments: v(comments), shares: v(shares) }
    return { accountId, date: String(r[day]), views: v(views), engagements: row.likes + row.comments + row.shares, published: 0, failed: 0, ...row, saves: null, reach: null }
  })
}

/** `videos.list` items → content rows (lifetime counts; the Data API exposes no share count). */
export function youtubePostsFromVideos(accountId: string, videos: Videos): InsightsPostRow[] {
  return (videos.items ?? [])
    .filter((v) => v.snippet?.publishedAt)
    .map((v) => ({
      externalPostId: v.id,
      accountId,
      publishedOn: utcDay(v.snippet!.publishedAt!),
      title: v.snippet?.title,
      thumbnailUrl: v.snippet?.thumbnails?.medium?.url ?? v.snippet?.thumbnails?.high?.url ?? v.snippet?.thumbnails?.default?.url,
      views: count(v.statistics?.viewCount),
      likes: count(v.statistics?.likeCount),
      comments: count(v.statistics?.commentCount),
      shares: null,
      saves: null,
      reach: null,
    }))
}

/**
 * Live YouTube insights (DESIGN §6.4): the channel's daily views/likes/comments/shares from YouTube Analytics
 * (`ids=channel==MINE`, scope `yt-analytics.readonly`), and the lifetime counts of every upload published in the
 * content lookback from the Data API (`playlistItems.list` on the uploads playlist + `videos.list`).
 */
export class YouTubeInsightsProvider implements InsightsProvider {
  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {}

  async sync(account: AccountCreds, since: string): Promise<RichInsightsBatch> {
    const token = await account.accessToken()
    const auth = { headers: { Authorization: `Bearer ${token}` }, retries: 1 }
    const today = this.deps.clock.today('UTC')
    const params = new URLSearchParams({ ids: 'channel==MINE', startDate: since, endDate: today, metrics: 'views,likes,comments,shares', dimensions: 'day', sort: 'day' })
    const report = await httpJson<Report>(`${ANALYTICS_URL}?${params}`, auth)
    const daily = youtubeDailyFromReport(account.id, report)

    const from = contentLookbackStart(since, today)
    const uploads = await this.uploadsPlaylist(account, auth)
    const listed: { id: string; publishedOn: string }[] = []
    let pageToken: string | undefined
    let ended = !uploads
    for (let page = 0; uploads && page < MAX_UPLOAD_PAGES; page++) {
      const q = new URLSearchParams({ part: 'contentDetails', playlistId: uploads, maxResults: '50', ...(pageToken ? { pageToken } : {}) })
      const res = await httpJson<PlaylistItems>(`${DATA_API}/playlistItems?${q}`, auth)
      let older = false
      for (const it of res.items ?? []) {
        const id = it.contentDetails?.videoId
        const at = it.contentDetails?.videoPublishedAt
        if (!id || !at) continue
        listed.push({ id, publishedOn: utcDay(at) })
        if (utcDay(at) < from) older = true
      }
      pageToken = res.nextPageToken
      ended = !pageToken
      if (ended || older) break
    }
    const ids = keptPosts(listed, from, today).map((l) => l.id)
    const posts: InsightsPostRow[] = []
    for (let i = 0; i < ids.length; i += 50) {
      const q = new URLSearchParams({ part: 'snippet,statistics', id: ids.slice(i, i + 50).join(','), maxResults: '50' })
      posts.push(...youtubePostsFromVideos(account.id, await httpJson<Videos>(`${DATA_API}/videos?${q}`, auth)))
    }
    // A deleted upload is gone from the playlist or from `videos.list`: either way it is not listed.
    const found = new Set(posts.map((p) => p.externalPostId))
    const asked = new Set(ids)
    return {
      daily,
      posts,
      coveredFrom: listingCoveredFrom(listed.map((l) => l.publishedOn), ended),
      listed: listed.filter((l) => !asked.has(l.id) || found.has(l.id)).map((l) => l.id),
    }
  }

  /** The uploads playlist saved by the profile sync, else `channels.list part=contentDetails`. */
  private async uploadsPlaylist(account: AccountCreds, auth: { headers: Record<string, string> }): Promise<string | null> {
    if (typeof account.meta.uploadsPlaylistId === 'string' && account.meta.uploadsPlaylistId) return account.meta.uploadsPlaylistId
    const q = new URLSearchParams({ part: 'contentDetails', ...(account.externalId ? { id: account.externalId } : { mine: 'true' }) })
    const res = await httpJson<Channels>(`${DATA_API}/channels?${q}`, auth)
    const channel = res.items?.[0]
    if (!channel) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 404, 'The YouTube channel is no longer available to this Google account')
    return channel.contentDetails?.relatedPlaylists?.uploads ?? null
  }
}
