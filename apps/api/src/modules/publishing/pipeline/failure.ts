import { formatDuration, isJobErrorCode, jobError, mediaCompat, PLATFORM_LABEL, PLATFORM_LIMITS, type JobError, type JobErrorCode, type JobErrorParams, type Platform } from '@smm/shared'
import { isProviderError, NotImplementedProviderError, ProviderError, type ProviderErrorCode } from '../../../providers/provider-errors.js'
import type { PublishMedia } from '../../../providers/provider.types.js'

/** Provider error code → the JobError catalog code shown to users. */
export function jobErrorCodeFor(code: ProviderErrorCode): JobErrorCode {
  if (isJobErrorCode(code)) return code
  switch (code) {
    case 'ERR_REAUTH_REQUIRED':
      return 'ERR_TOKEN_EXPIRED'
    case 'ERR_RATE_LIMITED':
      return 'ERR_PROVIDER_UNAVAILABLE'
    default:
      return 'ERR_PLATFORM_REJECTED'
  }
}

/** Keeps the params the catalog understands (`ProviderError.params` may carry provider extras like `retryAfterMs`). */
export function jobErrorParams(p: Record<string, string | number>): JobErrorParams {
  const out: JobErrorParams = {}
  if (typeof p.duration === 'string') out.duration = p.duration
  if (typeof p.limitMin === 'number') out.limitMin = p.limitMin
  if (typeof p.page === 'string') out.page = p.page
  if (typeof p.account === 'string') out.account = p.account
  if (typeof p.file === 'string') out.file = p.file
  if (typeof p.reason === 'string') out.reason = p.reason
  return out
}

/** Any thrown value → `{ code, retryable, params }` (unknown errors count as transient). */
export function normalizeError(e: unknown): { code: ProviderErrorCode; retryable: boolean; params: Record<string, string | number>; known: boolean } {
  if (isProviderError(e)) return { code: e.code, retryable: e.retryable, params: e.params, known: true }
  // A provider that is not implemented yet (foundation stub) is a configuration problem, not a transient one.
  if (e instanceof NotImplementedProviderError) return { code: 'ERR_PROVIDER_UNAVAILABLE', retryable: false, params: {}, known: true }
  return { code: 'ERR_PROVIDER_UNAVAILABLE', retryable: true, params: {}, known: false }
}

/** The JobError written to `publish_targets.error` (byte-identical to seeded sandbox errors for the same inputs). */
export function toJobError(e: unknown, platform: Platform, providerMode: 'sandbox' | 'live' = 'sandbox'): { code: JobErrorCode; error: JobError } {
  const n = normalizeError(e)
  const code = jobErrorCodeFor(n.code)
  const error = jobError(code, platform, jobErrorParams(n.params))
  if (providerMode === 'live' && platform === 'youtube' && code === 'ERR_QUOTA_EXCEEDED') {
    return {
      code,
      error: {
        ...error,
        message: 'YouTube upload limit reached — check project quota and channel limits',
        short: 'YouTube upload limit reached',
        detail: 'YouTube can enforce upload limits at both the Google Cloud project and channel level. Project quota is shared by every workspace using that Google Cloud project.',
        howToFix: 'Check the YouTube Data API quota for your Google Cloud project and the channel’s upload status, then retry after the relevant limit resets. The file stays in Drive.',
      },
    }
  }
  return { code, error }
}

export type FailureDecision =
  /** Rethrow: BullMQ retries the job (attempt counter unchanged; drawer shows "Queued for retry"). */
  | { action: 'retry' }
  /** Past the commit point and the outcome is unknown: rethrow and never write `failed` (the next run resumes/polls). */
  | { action: 'hold' }
  /** Write `failed` + JobError, then `UnrecoverableError`. */
  | { action: 'fail'; code: JobErrorCode; error: JobError }

/**
 * DESIGN §7.5 step 6 + §0 note 8.
 * - Before the commit point: retryable errors are retried while `workspace.autoRetry` is on and BullMQ has attempts
 *   left; everything else fails the target.
 * - Past the commit point (`committed`): the platform may already have the post. Only a non-retryable ProviderError
 *   thrown by the publisher (which polls the platform and therefore knows the post did not go out) fails the target;
 *   anything else — and any error raised by the worker's own preflight on a resumed run — holds.
 */
export function decideFailure(
  e: unknown,
  a: { platform: Platform; autoRetry: boolean; attemptsMade: number; maxAttempts: number; committed: boolean; phase: 'preflight' | 'publish'; providerMode?: 'sandbox' | 'live' },
): FailureDecision {
  const n = normalizeError(e)
  if (a.committed) {
    if (a.phase === 'preflight' || n.retryable || !n.known) return { action: 'hold' }
    return { action: 'fail', ...toJobError(e, a.platform, a.providerMode) }
  }
  if (n.retryable && a.autoRetry && a.attemptsMade + 1 < a.maxAttempts) return { action: 'retry' }
  return { action: 'fail', ...toJobError(e, a.platform, a.providerMode) }
}

/**
 * Runs that may end past the commit point without knowing whether the platform has the post (each one rethrows so
 * BullMQ retries / the sweep re-arms, and the next run polls). After this many the target fails with an explicit
 * "unconfirmed" error instead of looping forever; retrying it is then the user's call.
 */
export const MAX_HOLDS = 9

export function unconfirmedFailure(platform: Platform, runs: number): Extract<FailureDecision, { action: 'fail' }> {
  const reason = `no confirmation after ${runs} tries. The post may already be live — check the ${PLATFORM_LABEL[platform]} account before retrying`
  return { action: 'fail', code: 'ERR_PLATFORM_REJECTED', error: jobError('ERR_PLATFORM_REJECTED', platform, { reason }) }
}

const DURATION_LIMIT_SEC: Partial<Record<Platform, number>> = { tiktok: PLATFORM_LIMITS.tiktokMaxSec, instagram: PLATFORM_LIMITS.reelsMaxSec }

/**
 * Shared compatibility rule (`mediaCompat`, same as the create-post picker) applied at publish time. A file the
 * platform can't take fails before anything is streamed: over-long videos → ERR_DURATION_LIMIT (`{duration}` as
 * m:ss), anything else → ERR_UNSUPPORTED_MEDIA.
 */
export function compatError(platform: Platform, m: Pick<PublishMedia, 'kind' | 'durationSec' | 'width' | 'height' | 'name'>): ProviderError | null {
  const c = mediaCompat({ kind: m.kind, durationSec: m.durationSec ?? null, width: m.width ?? null, height: m.height ?? null })
  if (!c.unsupported.includes(platform)) return null
  const limit = DURATION_LIMIT_SEC[platform]
  if (m.kind === 'video' && limit !== undefined && (m.durationSec ?? 0) > limit)
    return new ProviderError('ERR_DURATION_LIMIT', false, { duration: formatDuration(m.durationSec ?? 0), limitMin: limit / 60 })
  return new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: m.name })
}
