import { canBeShort, YOUTUBE_CATEGORY_ID, type YouTubeSettings } from '@smm/shared'
import { bearer, jsonOf, readBody, retryAfterOf, send, statusError } from '../../../modules/publishing/pipeline/live-http.js'
import {
  clip,
  CommitLostError,
  pipelineContext,
  rangeChunks,
  readAll,
  sniffImageType,
  unconfirmedError,
  type PipelineContext,
} from '../../../modules/publishing/pipeline/publisher-kit.js'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, ProviderDeps, PublishContext, PublisherProvider, PublishResult } from '../../provider.types.js'

const API = 'https://www.googleapis.com'
const UPLOAD_URL = `${API}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`
const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024
/** A real playlist id (the create-post picker still stores labels such as 'fall-2025', REVIEW W5-2). */
const PLAYLIST_ID = /^(PL|UU|FL|OL|LL|RD)[A-Za-z0-9_-]{10,}$/

type UploadSession = { attempt: number; uri: string; fileId: string; size: number }
type Video = { id?: string }

/**
 * YouTube Data API v3 resumable upload (DESIGN §6.4, REVIEW W5-1/W5-2/W5-5).
 *
 * - `POST upload/youtube/v3/videos?uploadType=resumable` with the snippet/status metadata → session URI (saved in
 *   `providerState.upload`, keyed by attempt + file). Quota errors arrive here, before any byte is streamed.
 * - `PUT` 16 MiB chunks (multiples of 256 KiB) streamed from Drive by range; `308` + `Range` gives the next offset.
 *   A later run of the same attempt asks the session for its offset (`Content-Range: bytes *\/size`) and resumes.
 * - The video exists once the last chunk lands, so the commit point is right before that chunk. The session
 *   guarantees a single video, so a resumed run past the commit point keeps using it (never a new session).
 * - Best effort after publishing (event `warning`, never a failure): custom thumbnail (`thumbnails.set`, regular
 *   videos) and `playlistItems.insert` (needs the `youtube.force-ssl` scope and a real playlist id).
 *
 * Live readiness: projects that have not passed Google's API audit upload as private only. Upload quota allocation
 * depends on the Google Cloud project; project-level quota is shared by every workspace using that project.
 */
export class YouTubeLivePublisher implements PublisherProvider {
  readonly platform = 'youtube' as const
  protected chunkSize = 16 * 1024 * 1024

  constructor(protected readonly deps: ProviderDeps) {}

  /** `videos.delete` (`youtube.force-ssl`); a video that is already gone (404) counts as deleted. */
  async deletePost(account: AccountCreds, videoId: string): Promise<void> {
    const token = await account.accessToken()
    const res = await send(`${API}/youtube/v3/videos?${new URLSearchParams({ id: videoId })}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
    if (res.ok || res.status === 404) return
    throw await youtubeError(res, { account })
  }

  async preflight(raw: PublishContext): Promise<void> {
    const ctx = pipelineContext(raw)
    const image = ctx.media.find((m) => m.kind === 'image')
    if (image) throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: image.name })
    if (ctx.media.length !== 1) throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: `${ctx.media.length} files` })
  }

  async publish(raw: PublishContext): Promise<PublishResult> {
    const ctx = pipelineContext(raw)
    const m = ctx.media[0]
    if (!m) throw new ProviderError('ERR_FILE_MISSING', false, { file: 'video' })

    const saved = sessionOf(ctx, m.driveFileId, m.sizeBytes)
    let offset = 0
    let uri = saved?.uri
    if (uri) {
      const st = await this.offsetOf(ctx, uri, m.sizeBytes)
      if ('video' in st) return this.done(ctx, st.video)
      if ('gone' in st) uri = undefined
      else offset = st.next
    }
    if (!uri) {
      if (ctx.committedAt) throw unconfirmedError('youtube', 'the YouTube upload session expired before the video was confirmed')
      uri = await this.startSession(ctx, m.sizeBytes, m.mimeType)
      await ctx.saveState({ upload: { attempt: ctx.target.attempt, uri, fileId: m.driveFileId, size: m.sizeBytes } satisfies UploadSession })
    }

    let committed = !!ctx.committedAt
    for (;;) {
      const end = Math.min(offset + this.chunkSize, m.sizeBytes) - 1
      if (end === m.sizeBytes - 1 && !committed) {
        // The last chunk creates the video: commit point. The same session can never create a second video.
        const d = await ctx.commit({ youtubeSession: true })
        if (d === 'lost') throw new CommitLostError(ctx.target.id)
        committed = true
      }
      const res = await send(uri, {
        method: 'PUT',
        redirect: 'manual',
        headers: { 'Content-Length': String(end - offset + 1), 'Content-Range': `bytes ${offset}-${end}/${m.sizeBytes}`, 'Content-Type': m.mimeType || 'video/*' },
        body: await rangeChunks(ctx, 0, { start: offset, end }, { base: offset, total: m.sizeBytes }),
        signal: ctx.signal,
        timeoutMs: 10 * 60_000,
      })
      if (res.status === 308) {
        await res.body?.cancel().catch(() => undefined)
        offset = nextOffset(res.headers.get('range'))
        continue
      }
      if (res.ok) return this.done(ctx, await jsonOf<Video>(res))
      throw await youtubeError(res, ctx)
    }
  }

  /* ── Session ────────────────────────────────────────────────────── */

  private async startSession(ctx: PipelineContext, size: number, mime: string): Promise<string> {
    const s = ctx.target.settings as YouTubeSettings
    const short = s.publishAs === 'short' && canBeShort(ctx.media[0])
    const res = await send(UPLOAD_URL, {
      method: 'POST',
      headers: {
        ...bearer(await ctx.account.accessToken()),
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(size),
        'X-Upload-Content-Type': mime || 'video/*',
      },
      body: JSON.stringify({
        snippet: {
          title: youtubeText(s.title || ctx.postTitle, 100) || 'Untitled',
          description: youtubeText(shortsDescription(ctx.target.caption, short), 5000),
          tags: clipTags(s.tags),
          categoryId: YOUTUBE_CATEGORY_ID[s.category] ?? '22',
        },
        status: { privacyStatus: s.visibility, selfDeclaredMadeForKids: s.madeForKids },
      }),
      signal: ctx.signal,
      timeoutMs: 60_000,
    })
    const location = res.headers.get('location')
    if (res.ok && location) {
      await res.body?.cancel().catch(() => undefined)
      return location
    }
    throw await youtubeError(res, ctx)
  }

  /** Where the session stands: next byte offset, the finished video, or gone (expired / unknown). */
  private async offsetOf(ctx: PipelineContext, uri: string, size: number): Promise<{ next: number } | { video: Video } | { gone: true }> {
    const res = await send(uri, { method: 'PUT', redirect: 'manual', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${size}` }, signal: ctx.signal, timeoutMs: 30_000 })
    if (res.status === 308) {
      await res.body?.cancel().catch(() => undefined)
      return { next: nextOffset(res.headers.get('range')) }
    }
    if (res.ok) return { video: await jsonOf<Video>(res) }
    if (res.status === 404 || res.status === 410) return { gone: true }
    throw await youtubeError(res, ctx)
  }

  /* ── After the upload ───────────────────────────────────────────── */

  private async done(ctx: PipelineContext, video: Video): Promise<PublishResult> {
    if (!video.id) throw unconfirmedError('youtube', 'YouTube finished the upload without returning a video id')
    const s = ctx.target.settings as YouTubeSettings
    const short = s.publishAs === 'short' && canBeShort(ctx.media[0])
    const result: PublishResult = { externalPostId: video.id, externalUrl: short ? `https://www.youtube.com/shorts/${video.id}` : `https://www.youtube.com/watch?v=${video.id}` }
    await ctx.published(result)
    await ctx.onProgress(1, 1).catch(() => undefined)
    if (!short && s.thumbnailId) await this.bestEffort(ctx, 'thumbnail', () => this.setThumbnail(ctx, video.id!, s.thumbnailId!))
    if (s.playlist && s.playlist !== 'none') await this.bestEffort(ctx, 'playlist', () => this.addToPlaylist(ctx, video.id!, s.playlist))
    return result
  }

  private async bestEffort(ctx: PipelineContext, step: string, fn: () => Promise<void>) {
    try {
      await fn()
    } catch (e) {
      await ctx.warn(step, (e as Error).message).catch(() => undefined)
    }
  }

  private async setThumbnail(ctx: PipelineContext, videoId: string, driveFileId: string) {
    // Read at most one byte past the limit: enough to tell it is too big without pulling a large file.
    const bytes = await readAll(await ctx.openFile(driveFileId, { start: 0, end: THUMBNAIL_MAX_BYTES }))
    if (bytes.length > THUMBNAIL_MAX_BYTES) throw new Error('The thumbnail is over YouTube’s 2 MB limit')
    const res = await send(`${API}/upload/youtube/v3/thumbnails/set?${new URLSearchParams({ videoId, uploadType: 'media' })}`, {
      method: 'POST',
      headers: { ...bearer(await ctx.account.accessToken()), 'Content-Type': sniffImageType(bytes), 'Content-Length': String(bytes.length) },
      body: bytes,
      signal: ctx.signal,
    })
    if (!res.ok) throw new Error(`thumbnails.set failed (${res.status}): ${(await readBody(res)).text.slice(0, 300)}`)
  }

  private async addToPlaylist(ctx: PipelineContext, videoId: string, playlist: string) {
    if (!PLAYLIST_ID.test(playlist)) throw new Error(`“${playlist}” is not a YouTube playlist id; the video was not added to a playlist`)
    const res = await send(`${API}/youtube/v3/playlistItems?part=snippet`, {
      method: 'POST',
      headers: { ...bearer(await ctx.account.accessToken()), 'Content-Type': 'application/json' },
      body: JSON.stringify({ snippet: { playlistId: playlist, resourceId: { kind: 'youtube#video', videoId } } }),
      signal: ctx.signal,
    })
    if (!res.ok) throw new Error(`playlistItems.insert failed (${res.status}): ${(await readBody(res)).text.slice(0, 300)}`)
  }
}

/* ── Helpers ───────────────────────────────────────────────────────── */

function sessionOf(ctx: PipelineContext, fileId: string, size: number): UploadSession | null {
  const u = ctx.state.upload as Partial<UploadSession> | undefined
  if (!u || typeof u.uri !== 'string' || u.attempt !== ctx.target.attempt || u.fileId !== fileId || u.size !== size) return null
  return u as UploadSession
}

/** `Range: bytes=0-1048575` → 1048576 (no header → nothing stored yet → 0). */
export function nextOffset(range: string | null): number {
  const m = range ? /bytes=\d+-(\d+)/.exec(range) : null
  return m ? Number(m[1]) + 1 : 0
}

/** YouTube rejects `<` and `>` in titles and descriptions. */
const youtubeText = (s: string, max: number) => clip(s.replace(/[<>]/g, ''), max).trim()

/** Shorts get `#Shorts` only when the user's text lacks it. */
export function shortsDescription(caption: string, short: boolean): string {
  if (!short || /#shorts\b/i.test(caption)) return caption
  return caption ? `${caption}\n\n#Shorts` : '#Shorts'
}

/** Tags total at most 500 characters (YouTube counts a tag with spaces as quoted). */
function clipTags(tags: string[]): string[] {
  const out: string[] = []
  let total = 0
  for (const t of tags.map((x) => x.trim().replace(/[<>]/g, '')).filter(Boolean)) {
    const cost = t.length + (t.includes(' ') ? 2 : 0) + (out.length ? 1 : 0)
    if (total + cost > 500) break
    out.push(t)
    total += cost
  }
  return out
}

/** YouTube `{ error: { code, message, errors: [{ reason }] } }` → ProviderError. */
export async function youtubeError(res: Response, ctx: { account: { name: string } }): Promise<ProviderError> {
  const { text, json } = await readBody(res)
  const err = (json as { error?: { message?: string; errors?: { reason?: string }[] } } | null)?.error
  const reasons = (err?.errors ?? []).map((e) => e.reason ?? '')
  const message = err?.message || text || res.statusText
  if (reasons.some((r) => r === 'quotaExceeded' || r === 'uploadLimitExceeded' || r === 'dailyLimitExceeded')) return new ProviderError('ERR_QUOTA_EXCEEDED', false, {}, res.status, message)
  if (reasons.some((r) => r === 'rateLimitExceeded' || r === 'userRateLimitExceeded')) return new ProviderError('ERR_RATE_LIMITED', true, { retryAfterMs: retryAfterOf(res) ?? 60_000 }, res.status, message)
  if (res.status === 401) return new ProviderError('ERR_TOKEN_EXPIRED', false, { account: ctx.account.name }, res.status, message)
  if (reasons.some((r) => r === 'insufficientPermissions' || r === 'forbidden' || r === 'youtubeSignupRequired')) return new ProviderError('ERR_PERMISSION_REVOKED', false, { page: ctx.account.name }, res.status, message)
  return statusError(res.status, message, retryAfterOf(res))
}
