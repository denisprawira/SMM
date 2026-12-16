import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FacebookLivePublisher } from '../../../providers/live/meta/facebook.publisher.live.js'
import { InstagramLivePublisher } from '../../../providers/live/meta/instagram.publisher.live.js'
import { TikTokLivePublisher } from '../../../providers/live/tiktok/publisher.live.js'
import { YouTubeLivePublisher } from '../../../providers/live/youtube/publisher.live.js'
import type { ProviderDeps } from '../../../providers/provider.types.js'
import { fakeMedia, fakePipelineContext, type FakeCalls } from './fake-context.js'

/* ── Scripted fetch ────────────────────────────────────────────────── */

type Sent = { method: string; url: string; headers: Record<string, string>; bytes: number; text: string }
type Route = { method: string; match: RegExp; reply: (req: Sent) => Response | Promise<Response> }

let routes: Route[]
let sent: Sent[]
let log: string[]

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const on = (method: string, match: RegExp, reply: Route['reply']) => routes.push({ method, match, reply })
/** Replies in order, repeating the last one. */
const seq = (...replies: Route['reply'][]) => {
  let i = 0
  return (req: Sent) => replies[Math.min(i++, replies.length - 1)]!(req)
}

async function bodyOf(body: unknown): Promise<{ bytes: number; text: string }> {
  if (body == null) return { bytes: 0, text: '' }
  if (typeof body === 'string') return { bytes: body.length, text: body }
  if (body instanceof URLSearchParams) return { bytes: body.toString().length, text: body.toString() }
  if (body instanceof FormData) return { bytes: 0, text: [...body.keys()].join('&') }
  if (body instanceof Uint8Array) return { bytes: body.length, text: '' }
  let bytes = 0
  for await (const c of body as AsyncIterable<Uint8Array>) bytes += c.length
  return { bytes, text: '' }
}

beforeEach(() => {
  routes = []
  sent = []
  log = []
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input)
    const method = (init.method ?? 'GET').toUpperCase()
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
    const req: Sent = { method, url, headers, ...(await bodyOf(init.body)) }
    sent.push(req)
    log.push(`${method} ${url.replace(/\?.*$/, '')}${headers['content-range'] ? ` ${headers['content-range']}` : ''}`)
    const route = routes.find((r) => r.method === method && r.match.test(url))
    if (!route) throw new Error(`Unexpected ${method} ${url}`)
    return route.reply(req)
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const deps = { cfg: { env: { META_GRAPH_VERSION: 'v24.0', TIKTOK_APP_AUDITED: true } } } as unknown as ProviderDeps
/** Interleave the context's commit/published calls with the HTTP log. */
function wire(calls: FakeCalls) {
  const push = calls.log.push.bind(calls.log)
  calls.log.push = (...items: string[]) => {
    log.push(...items)
    return push(...items)
  }
}
const fast = <T extends object>(p: T): T => Object.assign(p, { pollIntervalMs: 1, pollTimeoutMs: 200, chunkSize: 10 })

/* ── TikTok ────────────────────────────────────────────────────────── */

describe('TikTok live publisher', () => {
  const creator = (o: Record<string, unknown> = {}) => json({ data: { privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], max_video_post_duration_sec: 600, ...o }, error: { code: 'ok' } })

  it('preflight rejects videos over the creator’s limit before anything is uploaded', async () => {
    on('POST', /creator_info/, () => creator())
    const { ctx } = fakePipelineContext({ platform: 'tiktok', media: [fakeMedia({ durationSec: 662 })] })
    await expect(new TikTokLivePublisher(deps).preflight(ctx)).rejects.toMatchObject({ code: 'ERR_DURATION_LIMIT', params: { duration: '11:02', limitMin: 10 } })
    expect(sent.map((s) => s.url)).toEqual(['https://open.tiktokapis.com/v2/post/publish/creator_info/query/'])
  })

  it('preflight rejects PNG photos (TikTok takes JPEG/WebP)', async () => {
    const { ctx } = fakePipelineContext({ platform: 'tiktok', media: [fakeMedia({ kind: 'image', mimeType: 'image/png', name: 'color_story_rust.png' })] })
    await expect(new TikTokLivePublisher(deps).preflight(ctx)).rejects.toMatchObject({ code: 'ERR_UNSUPPORTED_MEDIA', params: { file: 'color_story_rust.png' } })
  })

  it('video: init → chunks with Content-Range → commit right before the last chunk → status → published', async () => {
    on('POST', /creator_info/, () => creator())
    on('POST', /video\/init/, (req) => {
      expect(JSON.parse(req.text)).toMatchObject({
        post_info: { privacy_level: 'PUBLIC_TO_EVERYONE', disable_comment: false, disable_duet: false, disable_stitch: true, video_cover_timestamp_ms: 0 },
        source_info: { source: 'FILE_UPLOAD', video_size: 25, chunk_size: 10, total_chunk_count: 2 },
      })
      return json({ data: { publish_id: 'v_pub_1', upload_url: 'https://upload.tiktok.test/u1' }, error: { code: 'ok' } })
    })
    on('PUT', /upload\.tiktok\.test/, () => new Response(null, { status: 206 }))
    on('POST', /status\/fetch/, seq(() => json({ data: { status: 'PROCESSING_UPLOAD' }, error: { code: 'ok' } }), () => json({ data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: [7311] }, error: { code: 'ok' } })))
    const { ctx, calls } = fakePipelineContext({ platform: 'tiktok', media: [fakeMedia()] })
    wire(calls)
    const r = await fast(new TikTokLivePublisher(deps)).publish(ctx)
    expect(r).toEqual({ externalPostId: '7311', externalUrl: 'https://www.tiktok.com/@northwind.studio/video/7311' })
    expect(log).toEqual([
      'POST https://open.tiktokapis.com/v2/post/publish/creator_info/query/',
      'POST https://open.tiktokapis.com/v2/post/publish/video/init/',
      'PUT https://upload.tiktok.test/u1 bytes 0-9/25',
      'commit',
      'PUT https://upload.tiktok.test/u1 bytes 10-24/25',
      'POST https://open.tiktokapis.com/v2/post/publish/status/fetch/',
      'POST https://open.tiktokapis.com/v2/post/publish/status/fetch/',
      'published:7311',
    ])
    expect(sent.filter((s) => s.method === 'PUT').map((s) => s.bytes)).toEqual([10, 15])
    expect(calls.commits).toEqual([{ publishId: 'v_pub_1' }])
    expect(calls.progress.at(-1)).toEqual([25, 25])
  })

  it('narrows privacy for an unaudited app and records a warning', async () => {
    on('POST', /creator_info/, () => creator({ privacy_level_options: ['SELF_ONLY'] }))
    on('POST', /video\/init/, (req) => {
      expect(JSON.parse(req.text).post_info.privacy_level).toBe('SELF_ONLY')
      return json({ data: { publish_id: 'p2', upload_url: 'https://upload.tiktok.test/u2' }, error: { code: 'ok' } })
    })
    on('PUT', /upload\.tiktok\.test/, () => new Response(null, { status: 201 }))
    on('POST', /status\/fetch/, () => json({ data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: [] }, error: { code: 'ok' } }))
    const { ctx, calls } = fakePipelineContext({ platform: 'tiktok', media: [fakeMedia({ sizeBytes: 5 })] })
    expect(await fast(new TikTokLivePublisher(deps)).publish(ctx)).toEqual({ externalPostId: 'p2' })
    expect(calls.warnings.map((w) => w.step)).toEqual(['privacy'])
  })

  it('an unaudited app posts SELF_ONLY even when creator_info allows public', async () => {
    on('POST', /creator_info/, () => creator())
    on('POST', /video\/init/, (req) => {
      expect(JSON.parse(req.text).post_info.privacy_level).toBe('SELF_ONLY')
      return json({ data: { publish_id: 'p3', upload_url: 'https://upload.tiktok.test/u3' }, error: { code: 'ok' } })
    })
    on('PUT', /upload\.tiktok\.test/, () => new Response(null, { status: 201 }))
    on('POST', /status\/fetch/, () => json({ data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: [] }, error: { code: 'ok' } }))
    const unaudited = { cfg: { env: { TIKTOK_APP_AUDITED: false } } } as unknown as ProviderDeps
    const { ctx, calls } = fakePipelineContext({ platform: 'tiktok', media: [fakeMedia({ sizeBytes: 5 })] })
    expect(await fast(new TikTokLivePublisher(unaudited)).publish(ctx)).toEqual({ externalPostId: 'p3' })
    expect(calls.warnings).toEqual([expect.objectContaining({ step: 'privacy', message: expect.stringContaining('Only me') })])
  })

  it('past the commit point only polls the saved publish id (no second init, no upload)', async () => {
    on('POST', /status\/fetch/, (req) => {
      expect(JSON.parse(req.text)).toEqual({ publish_id: 'v_pub_1' })
      return json({ data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['99'] }, error: { code: 'ok' } })
    })
    const { ctx, calls } = fakePipelineContext({ platform: 'tiktok', media: [fakeMedia()], committedAt: new Date(), state: { attempt: 1, publishId: 'v_pub_1' } })
    expect(await fast(new TikTokLivePublisher(deps)).publish(ctx)).toMatchObject({ externalPostId: '99' })
    expect(sent).toHaveLength(1)
    expect(calls.commits).toEqual([])
  })

  it('a FAILED status means the post did not go out: non-retryable, mapped from fail_reason', async () => {
    on('POST', /status\/fetch/, () => json({ data: { status: 'FAILED', fail_reason: 'frame_rate_check_failed' }, error: { code: 'ok' } }))
    const { ctx } = fakePipelineContext({ platform: 'tiktok', media: [fakeMedia()], committedAt: new Date(), state: { attempt: 1, publishId: 'x' } })
    await expect(fast(new TikTokLivePublisher(deps)).publish(ctx)).rejects.toMatchObject({ code: 'ERR_UNSUPPORTED_MEDIA', retryable: false })
  })

  it('declares the 6 init calls per minute per user token limit', () => {
    expect(new TikTokLivePublisher(deps).accountRatePerMinute).toBe(6)
  })
})

/* ── YouTube ───────────────────────────────────────────────────────── */

describe('YouTube live publisher', () => {
  const SESSION = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=s1'

  it('resumable upload: session → 308 chunks → commit before the last chunk → video; extras are best effort', async () => {
    on('POST', /upload\/youtube\/v3\/videos\?uploadType=resumable/, (req) => {
      expect(req.headers['x-upload-content-length']).toBe('25')
      expect(JSON.parse(req.text)).toMatchObject({ snippet: { title: 'Fall drop', description: 'Autumn lookbook reel', categoryId: '26' }, status: { privacyStatus: 'public', selfDeclaredMadeForKids: false } })
      return new Response(null, { status: 200, headers: { location: SESSION } })
    })
    on('PUT', /upload_id=s1/, seq(() => new Response(null, { status: 308, headers: { range: 'bytes=0-9' } }), () => new Response(null, { status: 308, headers: { range: 'bytes=0-19' } }), () => json({ id: 'vid1' }, 201)))
    on('POST', /thumbnails\/set/, (req) => {
      expect(req.headers['content-type']).toBe('image/png')
      return json({})
    })
    const { ctx, calls } = fakePipelineContext({ platform: 'youtube', media: [fakeMedia()], settings: { title: 'Fall drop', publishAs: 'video', thumbnailId: 'drv_thumb', playlist: 'fall-2025' } as never })
    wire(calls)
    const r = await fast(new YouTubeLivePublisher(deps)).publish(ctx)
    expect(r).toEqual({ externalPostId: 'vid1', externalUrl: 'https://www.youtube.com/watch?v=vid1' })
    expect(log.slice(0, 6)).toEqual([
      'POST https://www.googleapis.com/upload/youtube/v3/videos',
      `PUT ${SESSION.replace(/\?.*$/, '')} bytes 0-9/25`,
      `PUT ${SESSION.replace(/\?.*$/, '')} bytes 10-19/25`,
      'commit',
      `PUT ${SESSION.replace(/\?.*$/, '')} bytes 20-24/25`,
      'published:vid1',
    ])
    expect(calls.saved[0]).toEqual({ upload: { attempt: 1, uri: SESSION, fileId: 'f_fx', size: 25 } })
    // The seed's playlist label is not a playlist id: a warning, the target stays published.
    expect(calls.warnings).toEqual([{ step: 'playlist', message: '“fall-2025” is not a YouTube playlist id; the video was not added to a playlist' }])
  })

  it('a later run of the same attempt resumes the session from YouTube’s offset (no new session)', async () => {
    on('PUT', /upload_id=s1/, (req) =>
      req.headers['content-range'] === 'bytes */25' ? new Response(null, { status: 308, headers: { range: 'bytes=0-19' } }) : json({ id: 'vid2' }, 200),
    )
    const { ctx, calls } = fakePipelineContext({ platform: 'youtube', media: [fakeMedia()], committedAt: new Date(), state: { upload: { attempt: 1, uri: SESSION, fileId: 'f_fx', size: 25 } } })
    expect(await fast(new YouTubeLivePublisher(deps)).publish(ctx)).toMatchObject({ externalPostId: 'vid2' })
    expect(sent.map((s) => s.headers['content-range'])).toEqual(['bytes */25', 'bytes 20-24/25'])
    expect(calls.commits).toEqual([])
  })

  it('quotaExceeded at session start → ERR_QUOTA_EXCEEDED (non-retryable) before any byte is streamed', async () => {
    on('POST', /uploadType=resumable/, () => json({ error: { code: 403, message: 'The request cannot be completed because you have exceeded your quota.', errors: [{ reason: 'quotaExceeded' }] } }, 403))
    const { ctx, calls } = fakePipelineContext({ platform: 'youtube', media: [fakeMedia()] })
    await expect(fast(new YouTubeLivePublisher(deps)).publish(ctx)).rejects.toMatchObject({ code: 'ERR_QUOTA_EXCEEDED', retryable: false })
    expect(calls.opened).toEqual([])
  })

  it('past the commit point an expired session cannot be confirmed → unconfirmed, never a second upload', async () => {
    on('PUT', /upload_id=s1/, () => new Response(null, { status: 404 }))
    const { ctx } = fakePipelineContext({ platform: 'youtube', media: [fakeMedia()], committedAt: new Date(), state: { upload: { attempt: 1, uri: SESSION, fileId: 'f_fx', size: 25 } } })
    await expect(fast(new YouTubeLivePublisher(deps)).publish(ctx)).rejects.toMatchObject({ code: 'ERR_PLATFORM_REJECTED', retryable: false })
    expect(sent.some((s) => s.method === 'POST')).toBe(false)
  })
})

/* ── Instagram ─────────────────────────────────────────────────────── */

describe('Instagram live publisher', () => {
  const G = 'https://graph.facebook.com/v24.0'

  it('Reel: container → rupload stream → FINISHED → commit → media_publish → permalink; comments off', async () => {
    on('POST', /\/ext_fx\/media$/, (req) => {
      expect(req.text).toContain('media_type=REELS')
      expect(req.text).toContain('upload_type=resumable')
      return json({ id: 'c1' })
    })
    on('POST', /rupload\.facebook\.com\/ig-api-upload\/v24\.0\/c1/, (req) => {
      expect(req.headers).toMatchObject({ authorization: 'OAuth tok_fx', offset: '0', file_size: '25' })
      expect(req.bytes).toBe(25)
      return json({ success: true })
    })
    on('GET', /\/c1\?/, () => json({ status_code: 'FINISHED' }))
    on('POST', /media_publish/, (req) => {
      expect(req.text).toContain('creation_id=c1')
      return json({ id: 'm1' })
    })
    on('GET', /\/m1\?/, () => json({ permalink: 'https://www.instagram.com/reel/abc/' }))
    on('POST', /\/m1$/, (req) => {
      expect(req.text).toContain('comment_enabled=false')
      return json({ success: true })
    })
    const { ctx, calls } = fakePipelineContext({ platform: 'instagram', media: [fakeMedia()], settings: { allowComments: false } as never })
    wire(calls)
    const r = await fast(new InstagramLivePublisher(deps)).publish(ctx)
    expect(r).toEqual({ externalPostId: 'm1', externalUrl: 'https://www.instagram.com/reel/abc/' })
    expect(log.indexOf('commit')).toBeLessThan(log.findIndex((l) => l.includes('media_publish')))
    expect(calls.published.map((p) => p.externalUrl ?? null)).toEqual([null, 'https://www.instagram.com/reel/abc/'])
    expect(sent.every((s) => !s.url.startsWith(G) || s.url.includes('access_token=tok_fx') || s.text.includes('access_token=tok_fx'))).toBe(true)
  })

  it('past the commit point a PUBLISHED container is matched to its media instead of publishing again', async () => {
    on('GET', /\/c9\?/, () => json({ status_code: 'PUBLISHED' }))
    on('GET', /\/ext_fx\/media\?/, () => json({ data: [{ id: 'm_other', caption: 'x' }, { id: 'm9', caption: 'Autumn lookbook reel' }] }))
    on('GET', /\/m9\?/, () => json({ permalink: 'https://www.instagram.com/p/m9/' }))
    const { ctx } = fakePipelineContext({ platform: 'instagram', media: [fakeMedia()], committedAt: new Date(), state: { ig: { attempt: 1, containerId: 'c9', uploaded: true } } })
    expect(await fast(new InstagramLivePublisher(deps)).publish(ctx)).toEqual({ externalPostId: 'm9', externalUrl: 'https://www.instagram.com/p/m9/' })
    expect(sent.some((s) => s.url.includes('media_publish'))).toBe(false)
  })

  it('an expired token (Graph code 190) fails as ERR_TOKEN_EXPIRED', async () => {
    on('GET', /content_publishing_limit/, () => json({ error: { code: 190, message: 'Error validating access token: Session has expired' } }, 400))
    const { ctx } = fakePipelineContext({ platform: 'instagram', media: [fakeMedia()] })
    await expect(new InstagramLivePublisher(deps).preflight(ctx)).rejects.toMatchObject({ code: 'ERR_TOKEN_EXPIRED', retryable: false })
  })

  it('preflight rejects PNG images and a full 24-hour publishing limit', async () => {
    const png = fakePipelineContext({ platform: 'instagram', media: [fakeMedia({ kind: 'image', mimeType: 'image/png', name: 'a.png' })] }).ctx
    await expect(new InstagramLivePublisher(deps).preflight(png)).rejects.toMatchObject({ code: 'ERR_UNSUPPORTED_MEDIA' })
    on('GET', /content_publishing_limit/, () => json({ data: [{ quota_usage: 100, config: { quota_total: 100 } }] }))
    const full = fakePipelineContext({ platform: 'instagram', media: [fakeMedia()] }).ctx
    await expect(new InstagramLivePublisher(deps).preflight(full)).rejects.toMatchObject({ code: 'ERR_PLATFORM_REJECTED', params: { reason: 'Instagram’s 24-hour publishing limit (100 posts) is reached' } })
  })
})

/* ── Facebook ──────────────────────────────────────────────────────── */

describe('Facebook live publisher', () => {
  it('Reel: start → rupload → commit → finish (PUBLISHED)', async () => {
    on('POST', /\/ext_fx\/video_reels$/, seq((req) => (expect(req.text).toContain('upload_phase=start'), json({ video_id: 'v1' })), (req) => (expect(req.text).toContain('video_state=PUBLISHED'), json({ success: true }))))
    on('POST', /rupload\.facebook\.com\/video-upload\/v24\.0\/v1/, (req) => (expect(req.bytes).toBe(25), json({ success: true })))
    const { ctx, calls } = fakePipelineContext({ platform: 'facebook', media: [fakeMedia({ width: 1080, height: 1920 })] })
    wire(calls)
    expect(await new FacebookLivePublisher(deps).publish(ctx)).toEqual({ externalPostId: 'v1', externalUrl: 'https://www.facebook.com/reel/v1' })
    expect(log.indexOf('commit')).toBe(log.length - 3) // … rupload, commit, finish, published
  })

  it('regular video: resumable start/transfer/finish on the graph-video host (REVIEW W5-6)', async () => {
    on(
      'POST',
      /graph-video\.facebook\.com\/v24\.0\/ext_fx\/videos$/,
      seq(
        () => json({ upload_session_id: 's1', video_id: 'v2', start_offset: '0', end_offset: '10' }),
        () => json({ start_offset: '10', end_offset: '25' }),
        () => json({ start_offset: '25', end_offset: '25' }),
        () => json({ success: true }),
      ),
    )
    const { ctx, calls } = fakePipelineContext({ platform: 'facebook', media: [fakeMedia({ durationSec: 600 })] })
    wire(calls)
    expect(await new FacebookLivePublisher(deps).publish(ctx)).toEqual({ externalPostId: 'v2', externalUrl: 'https://www.facebook.com/ext_fx/videos/v2' })
    expect(calls.opened.map((o) => o.range)).toEqual([
      { start: 0, end: 9 },
      { start: 10, end: 24 },
    ])
    expect(log.filter((l) => l === 'commit')).toHaveLength(1)
    expect(log.indexOf('commit')).toBe(log.length - 3)
  })

  it('past the commit point a video that is already publishing is confirmed without finishing again', async () => {
    on('GET', /\/v1\?/, () => json({ status: { video_status: 'processing', publishing_phase: { status: 'in_progress' } } }))
    const { ctx } = fakePipelineContext({ platform: 'facebook', media: [fakeMedia()], committedAt: new Date(), state: { fb: { attempt: 1, kind: 'reel', videoId: 'v1' } } })
    expect(await new FacebookLivePublisher(deps).publish(ctx)).toMatchObject({ externalPostId: 'v1' })
    expect(sent.map((s) => s.method)).toEqual(['GET'])
  })

  it('a revoked Page permission (Graph code 200) → ERR_PERMISSION_REVOKED with the Page name', async () => {
    on('POST', /video_reels/, () => json({ error: { code: 200, message: '(#200) Permissions error' } }, 403))
    const { ctx } = fakePipelineContext({ platform: 'facebook', media: [fakeMedia({ width: 1080, height: 1920 })] })
    await expect(new FacebookLivePublisher(deps).publish(ctx)).rejects.toMatchObject({ code: 'ERR_PERMISSION_REVOKED', params: { page: 'Northwind Studio' } })
  })
})
