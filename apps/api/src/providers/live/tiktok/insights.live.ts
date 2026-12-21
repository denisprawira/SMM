import type { Platform } from '@smm/shared'
import { contentLookbackStart, count, dailyFromPosts, keptPosts, listingCoveredFrom, utcDay, type InsightsPostRow, type RichInsightsBatch } from '../../../modules/analytics/insights-batch.js'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, InsightsProvider, ProviderDeps } from '../../provider.types.js'
import { httpJson } from '../http.js'

const VIDEO_LIST_URL = 'https://open.tiktokapis.com/v2/video/list/'
const VIDEO_FIELDS = 'id,title,video_description,create_time,cover_image_url,view_count,like_count,comment_count,share_count'
/** 20 videos per page (API maximum); bounded so one sync never pages forever. */
const MAX_PAGES = 25

export type TikTokVideo = {
  id: string
  title?: string
  video_description?: string
  create_time?: number
  /** Signed CDN link to the cover; it expires after a few hours to days. */
  cover_image_url?: string
  view_count?: number
  like_count?: number
  comment_count?: number
  share_count?: number
}
type VideoList = { data?: { videos?: TikTokVideo[]; cursor?: number; has_more?: boolean }; error?: { code?: string; message?: string } }

/** `video/list` items → content rows (TikTok reports no reach or saves through the Display API). */
export function tiktokPostsFromVideos(accountId: string, videos: TikTokVideo[]): InsightsPostRow[] {
  return videos
    .filter((v) => typeof v.create_time === 'number')
    .map((v) => ({
      externalPostId: v.id,
      accountId,
      publishedOn: utcDay(v.create_time!),
      title: (v.title || v.video_description || '').trim() || undefined,
      thumbnailUrl: v.cover_image_url || undefined,
      views: count(v.view_count),
      likes: count(v.like_count),
      comments: count(v.comment_count),
      shares: count(v.share_count),
      saves: null,
      reach: null,
    }))
}

/** TikTok's JSON envelope: `error.code` is `ok` on success, even on HTTP 200 failures. */
function checkEnvelope(res: VideoList) {
  const code = res.error?.code
  if (!code || code === 'ok') return
  const message = res.error?.message || code
  if (/access_token|scope_not_authorized|invalid_scope/i.test(code)) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 401, message)
  if (/rate_limit/i.test(code)) throw new ProviderError('ERR_RATE_LIMITED', true, {}, 429, message)
  throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, 503, message)
}

/**
 * Live TikTok insights (DESIGN §6.4): `POST /v2/video/list/` (scope `video.list`) pages the account's videos, newest
 * first, with their lifetime view/like/comment/share counts. The Display API has no account-level daily series, so
 * the daily rows attribute each video's counts to the day it was published (`dailyFromPosts`).
 */
export class TikTokInsightsProvider implements InsightsProvider {
  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {}

  async sync(account: AccountCreds, since: string): Promise<RichInsightsBatch> {
    const token = await account.accessToken()
    const today = this.deps.clock.today('UTC')
    const from = contentLookbackStart(since, today)
    const videos: TikTokVideo[] = []
    let cursor: number | undefined
    let ended = false
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await httpJson<VideoList>(`${VIDEO_LIST_URL}?fields=${VIDEO_FIELDS}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        json: { max_count: 20, ...(cursor !== undefined ? { cursor } : {}) },
        retries: 1,
      })
      checkEnvelope(res)
      const batch = res.data?.videos ?? []
      videos.push(...batch)
      const oldest = batch.at(-1)?.create_time
      ended = !res.data?.has_more
      if (ended || (oldest !== undefined && utcDay(oldest) < from) || res.data?.cursor === undefined) break
      cursor = res.data.cursor
    }
    const listed = tiktokPostsFromVideos(account.id, videos)
    const posts = keptPosts(listed, from, today)
    return {
      daily: dailyFromPosts(account.id, posts, from, today),
      posts,
      coveredFrom: listingCoveredFrom(listed.map((p) => p.publishedOn), ended),
      listed: listed.map((p) => p.externalPostId),
    }
  }
}
