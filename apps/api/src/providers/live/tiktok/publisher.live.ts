import { formatDuration, imagePublishIssue, PLATFORM_LIMITS, type TikTokPrivacy, type TikTokSettings } from '@smm/shared'
import { bearer, formatOfMime, jsonOf, retryAfterOf, send, statusError } from '../../../modules/publishing/pipeline/live-http.js'
import {
  chunkRanges,
  clip,
  CommitLostError,
  coverOffsetMs,
  pipelineContext,
  pollUntil,
  rangeChunks,
  unconfirmedError,
  type PipelineContext,
} from '../../../modules/publishing/pipeline/publisher-kit.js'
import { ProviderError } from '../../provider-errors.js'
import type { ProviderDeps, PublishContext, PublisherProvider, PublishResult } from '../../provider.types.js'
import { TIKTOK_API } from './profile.live.js'

/**
 * TikTok Content Posting API, Direct Post (DESIGN §6.4, REVIEW W5-1/W5-5).
 *
 * - Preflight: `creator_info/query` gives the creator's max video length, allowed privacy levels and disabled
 *   interactions; photo posts are checked against TikTok's image rules (JPEG/WebP ≤ 20 MB).
 * - Video (`FILE_UPLOAD`): `video/init` → `PUT upload_url` per chunk (`Content-Range`, streamed from Drive by range)
 *   → poll `status/fetch` until `PUBLISH_COMPLETE`. TikTok publishes once the last chunk lands, so the commit point
 *   is right before that chunk. A run before it simply starts over (an abandoned `publish_id` expires); a run past it
 *   only polls `status/fetch` with the saved `publish_id`.
 * - Photos (`PULL_FROM_URL`): TikTok pulls the signed `/api/media/:token` URLs (the domain must be verified in the
 *   TikTok app). `content/init` is the irreversible call.
 * - `init` is limited to 6 calls per minute per user token: `accountRatePerMinute` makes the worker delay the job.
 *
 * Live readiness: until the app passes TikTok's Content Posting audit every post is forced to `SELF_ONLY`; the
 * requested privacy is mapped onto `privacy_level_options` (never more public than asked) and a `warning` event is
 * written when it had to be narrowed.
 */
export class TikTokLivePublisher implements PublisherProvider {
  readonly platform = 'tiktok' as const
  readonly accountRatePerMinute = 6
  /** Bytes per chunk (5–64 MB; the last chunk absorbs the remainder, ≤ 128 MB). */
  protected chunkSize = 10_000_000
  protected pollIntervalMs = 5_000
  protected pollTimeoutMs = 15 * 60_000

  constructor(protected readonly deps: ProviderDeps) {}

  async preflight(raw: PublishContext): Promise<void> {
    const ctx = pipelineContext(raw)
    const images = ctx.media.filter((m) => m.kind === 'image')
    if (images.length > PLATFORM_LIMITS.tiktokCarouselMax) throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: `${images.length} images` })
    for (const m of images) {
      if (imagePublishIssue({ kind: 'image', format: formatOfMime(m.mimeType), sizeMb: m.sizeBytes / 1e6 }, 'tiktok')) throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: m.name })
    }
    const creator = await this.creatorInfo(ctx)
    const max = creator.max_video_post_duration_sec
    const long = ctx.media.find((m) => m.kind === 'video' && max && (m.durationSec ?? 0) > max)
    if (long && max) throw new ProviderError('ERR_DURATION_LIMIT', false, { duration: formatDuration(long.durationSec ?? 0), limitMin: Math.round(max / 60) })
    pickPrivacy((ctx.target.settings as TikTokSettings).whoCanView, this.privacyOptions(creator))
  }

  async publish(raw: PublishContext): Promise<PublishResult> {
    const ctx = pipelineContext(raw)
    if (ctx.committedAt) {
      const publishId = sameAttempt(ctx) ? ctx.state.publishId : undefined
      if (typeof publishId !== 'string' || !publishId) throw unconfirmedError('tiktok', 'TikTok’s publish id was not saved before the upload finished')
      return this.finish(ctx, publishId)
    }
    const settings = ctx.target.settings as TikTokSettings
    const creator = await this.creatorInfo(ctx)
    const privacy = pickPrivacy(settings.whoCanView, this.privacyOptions(creator))
    if (privacy.narrowed) {
      await ctx.warn(
        'privacy',
        this.deps.cfg.env.TIKTOK_APP_AUDITED
          ? `TikTok only allows ${privacy.level} for this account; the post was published with that setting`
          : 'Posted as “Only me”: the TikTok app hasn’t passed TikTok’s audit yet, so TikTok only accepts private posts',
      )
    }
    const postInfo = {
      privacy_level: privacy.level,
      disable_comment: !settings.allowComments || !!creator.comment_disabled,
    }
    return ctx.media[0]?.kind === 'image' ? this.publishPhotos(ctx, postInfo) : this.publishVideo(ctx, settings, creator, postInfo)
  }

  /* ── Video ──────────────────────────────────────────────────────── */

  private async publishVideo(ctx: PipelineContext, s: TikTokSettings, creator: CreatorInfo, postInfo: Record<string, unknown>): Promise<PublishResult> {
    const m = ctx.media[0]!
    const ranges = chunkRanges(m.sizeBytes, this.chunkSize, true)
    const init = await this.call<{ publish_id?: string; upload_url?: string }>(ctx, '/v2/post/publish/video/init/', {
      post_info: {
        ...postInfo,
        title: clip(ctx.target.caption, 2200),
        disable_duet: !s.allowDuet || !!creator.duet_disabled,
        disable_stitch: !s.allowStitch || !!creator.stitch_disabled,
        video_cover_timestamp_ms: coverOffsetMs(m, s.coverFrame),
        brand_content_toggle: s.brandedContent,
        brand_organic_toggle: false,
      },
      source_info: { source: 'FILE_UPLOAD', video_size: m.sizeBytes, chunk_size: ranges.length > 1 ? this.chunkSize : m.sizeBytes, total_chunk_count: ranges.length },
    })
    if (!init.publish_id || !init.upload_url) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, 'TikTok returned no upload URL')
    await ctx.saveState({ attempt: ctx.target.attempt, publishId: init.publish_id })

    for (const [k, r] of ranges.entries()) {
      if (k === ranges.length - 1) {
        // TikTok publishes as soon as the last chunk is in: the commit point.
        const d = await ctx.commit({ publishId: init.publish_id })
        if (d === 'lost') throw new CommitLostError(ctx.target.id)
      }
      const res = await send(init.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': m.mimeType || 'video/mp4', 'Content-Length': String(r.end - r.start + 1), 'Content-Range': `bytes ${r.start}-${r.end}/${m.sizeBytes}` },
        body: await rangeChunks(ctx, 0, r, { base: r.start, total: m.sizeBytes }),
        signal: ctx.signal,
        timeoutMs: 10 * 60_000,
      })
      if (!res.ok) throw statusError(res.status, `TikTok chunk upload failed (${res.status})`, retryAfterOf(res))
      await res.body?.cancel().catch(() => undefined)
    }
    return this.finish(ctx, init.publish_id)
  }

  /* ── Photos ─────────────────────────────────────────────────────── */

  private async publishPhotos(ctx: PipelineContext, postInfo: Record<string, unknown>): Promise<PublishResult> {
    const urls = ctx.media.map((_, i) => ctx.pullUrl(i))
    // TikTok starts pulling and posting on `content/init`: commit first.
    const d = await ctx.commit({ photo: true })
    if (d === 'lost') throw new CommitLostError(ctx.target.id)
    const init = await this.call<{ publish_id?: string }>(ctx, '/v2/post/publish/content/init/', {
      post_mode: 'DIRECT_POST',
      media_type: 'PHOTO',
      post_info: { ...postInfo, title: clip(ctx.postTitle, 90), description: clip(ctx.target.caption, 4000), auto_add_music: true },
      source_info: { source: 'PULL_FROM_URL', photo_cover_index: 0, photo_images: urls },
    })
    if (!init.publish_id) throw unconfirmedError('tiktok', 'TikTok accepted the photo post without a publish id')
    await ctx.saveState({ attempt: ctx.target.attempt, publishId: init.publish_id })
    await ctx.onProgress(1, 1)
    return this.finish(ctx, init.publish_id)
  }

  /* ── Status ─────────────────────────────────────────────────────── */

  /** Polls `status/fetch` until TikTok published (→ id) or failed (→ the post did not go out: non-retryable). */
  private async finish(ctx: PipelineContext, publishId: string): Promise<PublishResult> {
    const done = await pollUntil(
      async () => {
        const st = await this.call<{ status?: string; fail_reason?: string; publicaly_available_post_id?: (string | number)[] }>(ctx, '/v2/post/publish/status/fetch/', { publish_id: publishId })
        if (st.status === 'PUBLISH_COMPLETE') return st
        if (st.status === 'FAILED') throw failReasonError(st.fail_reason ?? '', ctx)
        return undefined
      },
      { intervalMs: this.pollIntervalMs, timeoutMs: this.pollTimeoutMs, signal: ctx.signal, what: 'TikTok to publish the post' },
    )
    // Private (SELF_ONLY) posts have no public id; the publish id still identifies the post.
    const postId = done.publicaly_available_post_id?.[0]
    const externalPostId = postId !== undefined ? String(postId) : publishId
    const profile = ctx.account.profileUrl ?? ''
    const result: PublishResult = { externalPostId, ...(postId !== undefined && /tiktok\.com\/@/.test(profile) ? { externalUrl: `${profile.replace(/\/+$/, '')}/video/${postId}` } : {}) }
    await ctx.published(result)
    return result
  }

  /* ── HTTP ───────────────────────────────────────────────────────── */

  /**
   * The privacy levels this post may use. `creator_info` lists every level a public account has, even for an unaudited
   * app, and TikTok then rejects anything but `SELF_ONLY` (`unaudited_client_can_only_post_to_private_accounts`), so
   * until `TIKTOK_APP_AUDITED` is set only `SELF_ONLY` is offered.
   */
  private privacyOptions(creator: CreatorInfo): string[] {
    return this.deps.cfg.env.TIKTOK_APP_AUDITED ? (creator.privacy_level_options ?? []) : ['SELF_ONLY']
  }

  private creatorInfo(ctx: PipelineContext) {
    return this.call<CreatorInfo>(ctx, '/v2/post/publish/creator_info/query/', {})
  }

  /** POST JSON to the Content Posting API; TikTok's `{ data, error }` envelope → data or a mapped ProviderError. */
  private async call<T>(ctx: PipelineContext, path: string, body: unknown): Promise<T> {
    const token = await ctx.account.accessToken()
    const res = await send(`${TIKTOK_API}${path}`, {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(body),
      signal: ctx.signal,
      timeoutMs: 30_000,
    })
    const json = await jsonOf<{ data?: T; error?: { code?: string; message?: string } }>(res)
    const code = json.error?.code
    if (res.ok && (!code || code === 'ok')) return (json.data ?? {}) as T
    throw tiktokApiError(res.status, code ?? '', json.error?.message || res.statusText, ctx, retryAfterOf(res))
  }
}

/* ── Mapping ───────────────────────────────────────────────────────── */

type CreatorInfo = {
  privacy_level_options?: string[]
  comment_disabled?: boolean
  duet_disabled?: boolean
  stitch_disabled?: boolean
  max_video_post_duration_sec?: number
}

const sameAttempt = (ctx: PipelineContext) => ctx.state.attempt === ctx.target.attempt

/** Relay privacy → TikTok privacy levels, least public first. */
const LEVELS = ['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE'] as const
const WANTED: Record<TikTokPrivacy, (typeof LEVELS)[number]> = { everyone: 'PUBLIC_TO_EVERYONE', friends: 'MUTUAL_FOLLOW_FRIENDS', 'only-me': 'SELF_ONLY' }

/**
 * The requested privacy if the creator may use it, else the most public allowed level that is not more public than
 * requested (an unaudited app only gets `SELF_ONLY`). No allowed level → rejected.
 */
export function pickPrivacy(whoCanView: TikTokPrivacy, options: string[]): { level: string; narrowed: boolean } {
  const wanted = WANTED[whoCanView]
  if (options.length === 0 || options.includes(wanted)) return { level: wanted, narrowed: false }
  for (let i = LEVELS.indexOf(wanted); i >= 0; i--) if (options.includes(LEVELS[i]!)) return { level: LEVELS[i]!, narrowed: true }
  throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: `none of the privacy levels this account allows (${options.join(', ')}) match “${whoCanView}”` })
}

/** TikTok `error.code` → ProviderError. */
export function tiktokApiError(status: number, code: string, message: string, ctx: Pick<PipelineContext, 'account'>, retryAfter?: number): ProviderError {
  switch (code) {
    case 'access_token_invalid':
    case 'token_not_authorized_for_specified_user':
      return new ProviderError('ERR_TOKEN_EXPIRED', false, { account: ctx.account.name }, status, message)
    case 'scope_not_authorized':
    case 'scope_permission_missed':
      return new ProviderError('ERR_PERMISSION_REVOKED', false, { page: ctx.account.name }, status, message)
    case 'rate_limit_exceeded':
      return new ProviderError('ERR_RATE_LIMITED', true, { retryAfterMs: retryAfter ?? 60_000 }, status, message)
    case 'spam_risk_too_many_posts':
    case 'spam_risk_user_banned_from_posting':
    case 'reached_active_user_cap':
      return new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: 'TikTok’s posting limit for this account is reached' }, status, message)
    case 'unaudited_client_can_only_post_to_private_accounts':
      // An unaudited app may only post SELF_ONLY *and* only to an account that is itself private.
      return new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: `the app hasn’t passed TikTok’s audit yet, so it can only post to a private account. Set ${ctx.account.name} to Private in the TikTok app (Settings and privacy → Privacy → Private account), then retry` }, status, message)
    case 'url_ownership_unverified':
      return new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: 'the media URL domain is not verified in the TikTok app' }, status, message)
    case 'internal_error':
      return new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, status, message)
    default:
      return statusError(status, code ? `${code}: ${message}` : message, retryAfter)
  }
}

/** `status/fetch` `fail_reason` → ProviderError. TikTok says the post did not go out, so none is retryable. */
export function failReasonError(reason: string, ctx: Pick<PipelineContext, 'media' | 'account'>): ProviderError {
  const file = ctx.media[0]?.name ?? 'The file'
  if (reason === 'duration_check_failed') return new ProviderError('ERR_DURATION_LIMIT', false, { duration: formatDuration(ctx.media[0]?.durationSec ?? 0) })
  if (/format_check|size_check|frame_rate_check|picture_size/.test(reason)) return new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file })
  if (reason === 'auth_removed') return new ProviderError('ERR_PERMISSION_REVOKED', false, { page: ctx.account.name })
  if (reason === 'internal') return new ProviderError('ERR_PROVIDER_UNAVAILABLE', false)
  return new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: reason || 'publishing failed' })
}
