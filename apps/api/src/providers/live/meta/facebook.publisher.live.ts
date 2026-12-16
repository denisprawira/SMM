import { canBeFacebookReel, imagePublishIssue, MAX_IMAGES, type FacebookSettings } from '@smm/shared'
import { formatOfMime } from '../../../modules/publishing/pipeline/live-http.js'
import { CommitLostError, pipelineContext, rangeChunks, readAll, unconfirmedError, type PipelineContext } from '../../../modules/publishing/pipeline/publisher-kit.js'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, ProviderDeps, PublishContext, PublisherProvider, PublishMedia, PublishResult } from '../../provider.types.js'
import { GraphClient, graphDelete } from './publisher-graph.live.js'

type FbState =
  | { attempt: number; kind: 'reel'; videoId: string }
  | { attempt: number; kind: 'video'; videoId: string; sessionId: string }
  | { attempt: number; kind: 'photos'; photoIds: string[] }

type VideoStatus = { status?: { video_status?: string; uploading_phase?: { status?: string; bytes_transferred?: number }; publishing_phase?: { status?: string } } }

/**
 * Facebook Pages publishing with the Page token (DESIGN §6.4, REVIEW W5-1/W5-6).
 *
 * - Reel (vertical, ≤ 90 s): `video_reels` start → stream to `rupload.facebook.com/video-upload/{ver}/{video}`
 *   (resumes from `uploading_phase.bytes_transferred`) → `finish` with `video_state=PUBLISHED` (commit point).
 * - Other videos: resumable `POST graph-video.facebook.com/{ver}/{page}/videos` start/transfer/finish; each
 *   `video_file_chunk` is a byte range read from Drive into memory (never disk); `finish` publishes (commit point).
 *   A run before the commit point starts a new session (an abandoned one never appears).
 * - Photos: one → `POST /{page}/photos` (published, irreversible); several → unpublished photos, then
 *   `POST /{page}/feed { attached_media }` (irreversible).
 * A run past the commit point asks the video for its publishing phase and finishes the same video object again only
 * when it was not published (a video id cannot become two posts). Photo posts cannot be verified → unconfirmed.
 * `allowComments=false` has no Page API equivalent (not applied); `allowEmbedding` maps to `embeddable`.
 */
export class FacebookLivePublisher implements PublisherProvider {
  readonly platform = 'facebook' as const

  constructor(protected readonly deps: ProviderDeps) {}

  /** `DELETE /{post-id | video-id}` with the Page token (`pages_manage_posts`). */
  deletePost(account: AccountCreds, externalPostId: string): Promise<void> {
    return graphDelete(this.deps, account, externalPostId)
  }

  async preflight(raw: PublishContext): Promise<void> {
    const ctx = pipelineContext(raw)
    const images = ctx.media.filter((m) => m.kind === 'image')
    const videos = ctx.media.length - images.length
    if (videos > 1 || (videos === 1 && images.length > 0) || images.length > MAX_IMAGES) throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: `${ctx.media.length} files` })
    for (const m of images) {
      if (imagePublishIssue({ kind: 'image', format: formatOfMime(m.mimeType), sizeMb: m.sizeBytes / 1e6 }, 'facebook')) throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: m.name })
    }
  }

  async publish(raw: PublishContext): Promise<PublishResult> {
    const ctx = pipelineContext(raw)
    const g = new GraphClient(this.deps, ctx)
    const saved = stateOf(ctx)
    const m = ctx.media[0]
    if (!m) throw new ProviderError('ERR_FILE_MISSING', false, { file: 'media' })
    if (ctx.committedAt) return this.resume(ctx, g, saved)
    if (m.kind === 'image') return this.publishPhotos(ctx, g)
    const asVideo = (ctx.target.settings as FacebookSettings).publishAs === 'video'
    return isReel(m) && !asVideo ? this.publishReel(ctx, g, m, saved) : this.publishVideo(ctx, g, m)
  }

  /* ── Reels ──────────────────────────────────────────────────────── */

  private async publishReel(ctx: PipelineContext, g: GraphClient, m: PublishMedia, saved: FbState | null): Promise<PublishResult> {
    const page = pageId(ctx)
    let videoId = saved?.kind === 'reel' ? saved.videoId : undefined
    let offset = 0
    if (videoId) {
      const st = await g.get<VideoStatus>(videoId, { fields: 'status' }).catch(() => null)
      const up = st?.status?.uploading_phase
      if (!st || up?.status === 'error') videoId = undefined
      else offset = up?.status === 'complete' ? m.sizeBytes : Math.min(up?.bytes_transferred ?? 0, m.sizeBytes)
    }
    if (!videoId) {
      const start = await g.post<{ video_id?: string }>(`${page}/video_reels`, { upload_phase: 'start' })
      if (!start.video_id) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, 'Facebook returned no video id')
      videoId = start.video_id
      await ctx.saveState({ fb: { attempt: ctx.target.attempt, kind: 'reel', videoId } satisfies FbState })
    }
    if (offset < m.sizeBytes) await g.rupload(`https://rupload.facebook.com/video-upload/${g.version}/${videoId}`, m.sizeBytes, offset)

    const d = await ctx.commit({ fbVideoId: videoId })
    if (d === 'lost') throw new CommitLostError(ctx.target.id)
    return this.finishReel(ctx, g, videoId)
  }

  private async finishReel(ctx: PipelineContext, g: GraphClient, videoId: string): Promise<PublishResult> {
    const r = await g.post<{ success?: boolean }>(`${pageId(ctx)}/video_reels`, { upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', description: ctx.target.caption })
    if (r.success === false) throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: 'Facebook did not accept the Reel' })
    return this.done(ctx, { externalPostId: videoId, externalUrl: `https://www.facebook.com/reel/${videoId}` })
  }

  /* ── Regular videos ─────────────────────────────────────────────── */

  private async publishVideo(ctx: PipelineContext, g: GraphClient, m: PublishMedia): Promise<PublishResult> {
    const page = pageId(ctx)
    const start = await g.post<{ upload_session_id?: string; video_id?: string; start_offset?: string; end_offset?: string }>(
      `${page}/videos`,
      { upload_phase: 'start', file_size: m.sizeBytes },
      { host: 'graph-video' },
    )
    if (!start.upload_session_id || !start.video_id) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, 'Facebook returned no upload session')
    await ctx.saveState({ fb: { attempt: ctx.target.attempt, kind: 'video', videoId: start.video_id, sessionId: start.upload_session_id } satisfies FbState })

    let from = Number(start.start_offset ?? 0)
    let to = Number(start.end_offset ?? m.sizeBytes)
    while (from < to) {
      const bytes = await readAll(await rangeChunks(ctx, 0, { start: from, end: Math.min(to, m.sizeBytes) - 1 }, { base: from, total: m.sizeBytes }))
      const form = new FormData()
      form.append('video_file_chunk', new Blob([bytes], { type: m.mimeType || 'video/mp4' }), m.name)
      const next = await g.post<{ start_offset?: string; end_offset?: string }>(
        `${page}/videos`,
        { upload_phase: 'transfer', upload_session_id: start.upload_session_id, start_offset: from },
        { host: 'graph-video', form, timeoutMs: 10 * 60_000 },
      )
      from = Number(next.start_offset ?? to)
      to = Number(next.end_offset ?? from)
    }

    const d = await ctx.commit({ fbVideoId: start.video_id })
    if (d === 'lost') throw new CommitLostError(ctx.target.id)
    return this.finishVideo(ctx, g, start.video_id, start.upload_session_id)
  }

  private async finishVideo(ctx: PipelineContext, g: GraphClient, videoId: string, sessionId: string): Promise<PublishResult> {
    const s = ctx.target.settings as FacebookSettings
    const r = await g.post<{ success?: boolean }>(
      `${pageId(ctx)}/videos`,
      { upload_phase: 'finish', upload_session_id: sessionId, description: ctx.target.caption, published: true, embeddable: s.allowEmbedding },
      { host: 'graph-video' },
    )
    if (r.success === false) throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: 'Facebook did not accept the video' })
    return this.done(ctx, { externalPostId: videoId, externalUrl: `https://www.facebook.com/${pageId(ctx)}/videos/${videoId}` })
  }

  /* ── Photos ─────────────────────────────────────────────────────── */

  private async publishPhotos(ctx: PipelineContext, g: GraphClient): Promise<PublishResult> {
    const page = pageId(ctx)
    const upload = async (i: number, published: boolean, extra: Record<string, string> = {}) => {
      const m = ctx.media[i]!
      const bytes = await readAll(await ctx.openMedia(i))
      const form = new FormData()
      form.append('source', new Blob([bytes], { type: m.mimeType || 'image/jpeg' }), m.name)
      return g.post<{ id?: string; post_id?: string }>(`${page}/photos`, { published, ...extra }, { form })
    }

    if (ctx.media.length === 1) {
      const d = await ctx.commit({ fbPhotos: 1 })
      if (d === 'lost') throw new CommitLostError(ctx.target.id)
      const r = await upload(0, true, { message: ctx.target.caption })
      const id = r.post_id ?? r.id
      if (!id) throw unconfirmedError('facebook', 'Facebook accepted the photo without returning its id')
      return this.done(ctx, { externalPostId: id, externalUrl: `https://www.facebook.com/${id}` })
    }

    // Unpublished photos are invisible until attached, so uploading them is not the commit point.
    const photoIds: string[] = []
    for (let i = 0; i < ctx.media.length; i++) {
      const r = await upload(i, false)
      if (!r.id) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, 'Facebook returned no photo id')
      photoIds.push(r.id)
      await ctx.onProgress(i + 1, ctx.media.length)
    }
    await ctx.saveState({ fb: { attempt: ctx.target.attempt, kind: 'photos', photoIds } satisfies FbState })
    const d = await ctx.commit({ fbPhotos: photoIds.length })
    if (d === 'lost') throw new CommitLostError(ctx.target.id)
    const post = await g.post<{ id?: string }>(`${page}/feed`, {
      message: ctx.target.caption,
      ...Object.fromEntries(photoIds.map((id, i) => [`attached_media[${i}]`, JSON.stringify({ media_fbid: id })])),
    })
    if (!post.id) throw unconfirmedError('facebook', 'Facebook accepted the post without returning its id')
    return this.done(ctx, { externalPostId: post.id, externalUrl: `https://www.facebook.com/${post.id}` })
  }

  /* ── Resume past the commit point ───────────────────────────────── */

  private async resume(ctx: PipelineContext, g: GraphClient, saved: FbState | null): Promise<PublishResult> {
    if (!saved || saved.kind === 'photos') throw unconfirmedError('facebook', 'Facebook photo posts can’t be checked after an interrupted publish')
    const st = await g.get<VideoStatus>(saved.videoId, { fields: 'status' })
    const publishing = st.status?.publishing_phase?.status
    if (st.status?.video_status === 'error' || publishing === 'error') throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: 'Facebook could not process the video' })
    if (publishing === 'complete' || publishing === 'in_progress') {
      const url = saved.kind === 'reel' ? `https://www.facebook.com/reel/${saved.videoId}` : `https://www.facebook.com/${pageId(ctx)}/videos/${saved.videoId}`
      return this.done(ctx, { externalPostId: saved.videoId, externalUrl: url })
    }
    // Not published yet: finishing the same video object again cannot create a second post.
    return saved.kind === 'reel' ? this.finishReel(ctx, g, saved.videoId) : this.finishVideo(ctx, g, saved.videoId, saved.sessionId)
  }

  private async done(ctx: PipelineContext, result: PublishResult): Promise<PublishResult> {
    await ctx.published(result)
    await ctx.onProgress(1, 1).catch(() => undefined)
    return result
  }
}

/** Vertical videos up to 90 s can go out as Reels (unless `publishAs: 'video'`); everything else (or unknown dimensions) as a regular Page video. */
export const isReel = (m: Pick<PublishMedia, 'kind' | 'durationSec' | 'width' | 'height'>) => canBeFacebookReel(m)

function pageId(ctx: PipelineContext) {
  const id = ctx.account.externalId || (typeof ctx.account.meta.pageId === 'string' ? ctx.account.meta.pageId : '')
  if (!id) throw new ProviderError('ERR_TOKEN_EXPIRED', false, { account: ctx.account.name }, undefined, 'The Facebook Page has no platform id')
  return id
}

function stateOf(ctx: PipelineContext): FbState | null {
  const s = ctx.state.fb as FbState | null | undefined
  return s && s.attempt === ctx.target.attempt ? s : null
}
