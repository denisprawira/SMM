import { jobError } from '@smm/shared'
import { describe, expect, it } from 'vitest'
import { NotImplementedProviderError, ProviderError } from '../../../providers/provider-errors.js'
import { compatError, decideFailure, jobErrorCodeFor, MAX_HOLDS, toJobError, unconfirmedFailure } from './failure.js'

const base = { platform: 'tiktok' as const, autoRetry: true, attemptsMade: 0, maxAttempts: 3, committed: false, phase: 'publish' as const }
const transient = new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, 503)
const rejected = new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: 'bad caption' }, 400)

describe('decideFailure (DESIGN §7.5 step 6, §0 note 8)', () => {
  it('auto-retries retryable errors while autoRetry is on and BullMQ has attempts left (attemptsMade < 2)', () => {
    expect(decideFailure(transient, base)).toEqual({ action: 'retry' })
    expect(decideFailure(transient, { ...base, attemptsMade: 1 })).toEqual({ action: 'retry' })
    expect(decideFailure(transient, { ...base, attemptsMade: 2 })).toMatchObject({ action: 'fail', code: 'ERR_PROVIDER_UNAVAILABLE' })
  })

  it('fails at once when autoRetry is off or the error is not retryable', () => {
    expect(decideFailure(transient, { ...base, autoRetry: false })).toMatchObject({ action: 'fail', code: 'ERR_PROVIDER_UNAVAILABLE' })
    expect(decideFailure(rejected, base)).toEqual({ action: 'fail', code: 'ERR_PLATFORM_REJECTED', error: jobError('ERR_PLATFORM_REJECTED', 'tiktok', { reason: 'bad caption' }) })
  })

  it('treats unknown errors as transient, and a stub provider as a configuration failure', () => {
    expect(decideFailure(new Error('socket hang up'), base)).toEqual({ action: 'retry' })
    expect(decideFailure(new NotImplementedProviderError('x'), base)).toMatchObject({ action: 'fail', code: 'ERR_PROVIDER_UNAVAILABLE' })
  })

  it('past the commit point, holds unless the publisher knows the post did not go out', () => {
    const committed = { ...base, committed: true }
    expect(decideFailure(transient, committed)).toEqual({ action: 'hold' })
    expect(decideFailure(new Error('timeout'), committed)).toEqual({ action: 'hold' })
    expect(decideFailure(rejected, { ...committed, phase: 'preflight' })).toEqual({ action: 'hold' })
    expect(decideFailure(rejected, committed)).toMatchObject({ action: 'fail', code: 'ERR_PLATFORM_REJECTED' })
  })

  it('gives up holding with an explicit “unconfirmed” error', () => {
    const d = unconfirmedFailure('youtube', MAX_HOLDS)
    expect(d.code).toBe('ERR_PLATFORM_REJECTED')
    expect(d.error.remedy).toBe('retry')
    expect(d.error.detail).toBe('YouTube returned: no confirmation after 9 tries. The post may already be live — check the YouTube account before retrying')
  })
})

describe('JobError mapping', () => {
  it('maps provider-only codes onto the catalog', () => {
    expect(jobErrorCodeFor('ERR_REAUTH_REQUIRED')).toBe('ERR_TOKEN_EXPIRED')
    expect(jobErrorCodeFor('ERR_RATE_LIMITED')).toBe('ERR_PROVIDER_UNAVAILABLE')
    expect(jobErrorCodeFor('ERR_UNKNOWN')).toBe('ERR_PLATFORM_REJECTED')
    expect(jobErrorCodeFor('ERR_QUOTA_EXCEEDED')).toBe('ERR_QUOTA_EXCEEDED')
  })

  it('produces the seeded errors byte for byte (retrying a seeded failure writes the same JobError)', () => {
    expect(toJobError(new ProviderError('ERR_DURATION_LIMIT', false, { duration: '11:02', limitMin: 10 }), 'tiktok').error).toEqual(jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }))
    expect(toJobError(new ProviderError('ERR_QUOTA_EXCEEDED', false), 'youtube').error).toEqual(jobError('ERR_QUOTA_EXCEEDED', 'youtube'))
    expect(toJobError(new ProviderError('ERR_PERMISSION_REVOKED', false, { page: 'Northwind Studio' }), 'facebook').error).toEqual(
      jobError('ERR_PERMISSION_REVOKED', 'facebook', { page: 'Northwind Studio' }),
    )
  })

  it('uses live YouTube quota guidance without changing sandbox fixture copy', () => {
    const quota = new ProviderError('ERR_QUOTA_EXCEEDED', false)
    expect(toJobError(quota, 'youtube').error).toEqual(jobError('ERR_QUOTA_EXCEEDED', 'youtube'))
    expect(toJobError(quota, 'youtube', 'live').error).toMatchObject({
      message: 'YouTube upload limit reached — check project quota and channel limits',
      detail: expect.stringContaining('every workspace'),
      howToFix: expect.stringContaining('Google Cloud project'),
    })
    expect(decideFailure(quota, { ...base, platform: 'youtube', providerMode: 'live' })).toMatchObject({
      action: 'fail',
      error: { message: 'YouTube upload limit reached — check project quota and channel limits' },
    })
  })

  it('drops provider extras the catalog does not know', () => {
    expect(toJobError(new ProviderError('ERR_RATE_LIMITED', true, { retryAfterMs: 5000 }), 'instagram').error).toEqual(jobError('ERR_PROVIDER_UNAVAILABLE', 'instagram'))
  })
})

describe('compatError (shared mediaCompat at publish time)', () => {
  it('rejects over-long videos with the m:ss duration and the platform limit', () => {
    expect(compatError('tiktok', { kind: 'video', durationSec: 662, name: 'spring.mp4' })).toMatchObject({ code: 'ERR_DURATION_LIMIT', params: { duration: '11:02', limitMin: 10 } })
    expect(compatError('instagram', { kind: 'video', durationSec: 1120, name: 'seams.mp4' })).toMatchObject({ code: 'ERR_DURATION_LIMIT', params: { duration: '18:40', limitMin: 15 } })
  })

  it('rejects other unsupported combinations as unsupported media', () => {
    expect(compatError('youtube', { kind: 'image', name: 'flatlay.jpg' })).toMatchObject({ code: 'ERR_UNSUPPORTED_MEDIA', params: { file: 'flatlay.jpg' } })
    // Landscape long-form (6 min, 16:9) is YouTube & Facebook only.
    expect(compatError('tiktok', { kind: 'video', durationSec: 360, width: 1920, height: 1080, name: 'tour.mov' })).toMatchObject({ code: 'ERR_UNSUPPORTED_MEDIA' })
  })

  it('accepts what the platform takes', () => {
    expect(compatError('tiktok', { kind: 'video', durationSec: 45, name: 'a.mp4' })).toBeNull()
    expect(compatError('youtube', { kind: 'video', durationSec: 1120, name: 'b.mp4' })).toBeNull()
    expect(compatError('facebook', { kind: 'image', name: 'c.jpg' })).toBeNull()
  })
})
