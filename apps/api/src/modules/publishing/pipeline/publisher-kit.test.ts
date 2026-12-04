import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { pickPrivacy, tiktokApiError, failReasonError } from '../../../providers/live/tiktok/publisher.live.js'
import { isReel } from '../../../providers/live/meta/facebook.publisher.live.js'
import { metaPublishError } from '../../../providers/live/meta/publisher-graph.live.js'
import { nextOffset, shortsDescription } from '../../../providers/live/youtube/publisher.live.js'
import { CancelledError, ProviderError } from '../../../providers/provider-errors.js'
import { busyDelay } from './account-locks.js'
import { fakeMedia } from './fake-context.js'
import { chunkRanges, countedChunks, coverOffsetMs, drain, pollUntil, sniffImageType, unconfirmedError } from './publisher-kit.js'
import { ProgressThrottle } from './upload-progress.js'

const signal = new AbortController().signal

describe('chunkRanges', () => {
  it('splits into inclusive ranges', () => {
    expect(chunkRanges(25, 10)).toEqual([
      { start: 0, end: 9 },
      { start: 10, end: 19 },
      { start: 20, end: 24 },
    ])
  })
  it('lets the last chunk absorb the remainder (TikTok total_chunk_count = floor(size / chunk))', () => {
    expect(chunkRanges(25, 10, true)).toEqual([
      { start: 0, end: 9 },
      { start: 10, end: 24 },
    ])
    expect(chunkRanges(7, 10, true)).toEqual([{ start: 0, end: 6 }])
    expect(chunkRanges(0, 10)).toEqual([])
  })
})

describe('countedChunks', () => {
  it('reports cumulative progress against the whole upload', async () => {
    const seen: [number, number][] = []
    const n = await drain(countedChunks(Readable.from([Buffer.alloc(4), Buffer.alloc(6)]), { signal, onProgress: async (a, b) => void seen.push([a, b]) }, { base: 100, total: 200 }))
    expect(n).toBe(10)
    expect(seen).toEqual([
      [104, 200],
      [110, 200],
    ])
  })
  it('stops (and destroys the Drive stream) when onProgress throws CancelledError', async () => {
    const src = Readable.from([Buffer.alloc(4), Buffer.alloc(4), Buffer.alloc(4)])
    const onProgress = async (sent: number) => {
      if (sent >= 8) throw new CancelledError('t1')
    }
    await expect(drain(countedChunks(src, { signal, onProgress }, { total: 12 }))).rejects.toBeInstanceOf(CancelledError)
    expect(src.destroyed).toBe(true)
  })
  it('paces the stream to bytesPerSec', async () => {
    const started = Date.now()
    await drain(countedChunks(Readable.from([Buffer.alloc(1000), Buffer.alloc(1000)]), { signal, onProgress: async () => undefined }, { total: 2000, bytesPerSec: 10_000 }))
    expect(Date.now() - started).toBeGreaterThanOrEqual(150)
  })
})

describe('pollUntil', () => {
  it('returns the first defined value', async () => {
    let n = 0
    await expect(pollUntil(async () => (++n === 3 ? 'done' : undefined), { intervalMs: 1, timeoutMs: 1000, signal, what: 'x' })).resolves.toBe('done')
  })
  it('times out with a retryable error (outcome unknown)', async () => {
    await expect(pollUntil(async () => undefined, { intervalMs: 5, timeoutMs: 20, signal, what: 'TikTok' })).rejects.toMatchObject({ code: 'ERR_PROVIDER_UNAVAILABLE', retryable: true })
  })
})

describe('ProgressThrottle (≥ 1 s or ≥ 5 points)', () => {
  it('writes on a 5-point step or after a second', () => {
    const t = new ProgressThrottle(0)
    expect(t.next(3, 100, 100)).toBeNull()
    expect(t.next(5, 100, 200)).toBe(5)
    expect(t.next(7, 100, 300)).toBeNull()
    expect(t.next(7, 100, 1300)).toBe(7)
    expect(t.next(100, 100, 1301)).toBe(100)
  })
  it('always writes the first 100 %', () => {
    const t = new ProgressThrottle(0)
    expect(t.next(98, 100, 10)).toBe(98)
    expect(t.next(100, 100, 20)).toBe(100)
    expect(t.next(100, 100, 30)).toBeNull()
  })
  it('clamps to 0–100', () => {
    expect(ProgressThrottle.percent(5, 0)).toBe(0)
    expect(ProgressThrottle.percent(300, 200)).toBe(100)
    expect(ProgressThrottle.percent(159, 248)).toBe(64)
  })
})

describe('busyDelay', () => {
  it('backs off from 3 s to at most 60 s (+ < 1 s jitter)', () => {
    expect(busyDelay(0)).toBeGreaterThanOrEqual(3000)
    expect(busyDelay(0)).toBeLessThan(4000)
    expect(busyDelay(2)).toBeGreaterThanOrEqual(12_000)
    expect(busyDelay(10)).toBeGreaterThanOrEqual(60_000)
    expect(busyDelay(10)).toBeLessThan(61_000)
  })
})

describe('small helpers', () => {
  it('maps the cover frame index (6 evenly spaced frames) to an offset', () => {
    expect(coverOffsetMs({ durationSec: 60 }, 0)).toBe(0)
    expect(coverOffsetMs({ durationSec: 60 }, 3)).toBe(30_000)
    expect(coverOffsetMs({ durationSec: 60 }, 99)).toBe(50_000)
  })
  it('sniffs thumbnail image types', () => {
    expect(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff]))).toBe('image/jpeg')
  })
  it('unconfirmed errors are non-retryable rejections with “check the account” copy', () => {
    expect(unconfirmedError('facebook', 'x')).toMatchObject({ code: 'ERR_PLATFORM_REJECTED', retryable: false, params: { reason: 'x. The post may already be live — check the Facebook account before retrying' } })
  })
})

describe('live mapping rules', () => {
  const account = { account: { name: 'Northwind Studio' } } as never
  it('TikTok privacy: requested level when allowed, else never more public than asked (unaudited apps → SELF_ONLY)', () => {
    expect(pickPrivacy('everyone', ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'])).toEqual({ level: 'PUBLIC_TO_EVERYONE', narrowed: false })
    expect(pickPrivacy('everyone', ['SELF_ONLY'])).toEqual({ level: 'SELF_ONLY', narrowed: true })
    expect(pickPrivacy('friends', ['FOLLOWER_OF_CREATOR', 'SELF_ONLY'])).toEqual({ level: 'SELF_ONLY', narrowed: true })
    expect(() => pickPrivacy('only-me', ['PUBLIC_TO_EVERYONE'])).toThrow(ProviderError)
  })
  it('TikTok API and status errors', () => {
    expect(tiktokApiError(401, 'access_token_invalid', 'x', account)).toMatchObject({ code: 'ERR_TOKEN_EXPIRED', params: { account: 'Northwind Studio' } })
    expect(tiktokApiError(429, 'rate_limit_exceeded', 'x', account)).toMatchObject({ code: 'ERR_RATE_LIMITED', retryable: true })
    expect(tiktokApiError(403, 'unaudited_client_can_only_post_to_private_accounts', 'x', account)).toMatchObject({ code: 'ERR_PLATFORM_REJECTED', retryable: false })
    const ctx = { media: [fakeMedia({ durationSec: 662 })], account: { name: 'Northwind Studio' } } as never
    expect(failReasonError('duration_check_failed', ctx)).toMatchObject({ code: 'ERR_DURATION_LIMIT', retryable: false, params: { duration: '11:02' } })
    expect(failReasonError('file_format_check_failed', ctx)).toMatchObject({ code: 'ERR_UNSUPPORTED_MEDIA', retryable: false })
  })
  it('Meta Graph errors (REVIEW W5-6: 190 is an expired token, not a revoked permission)', () => {
    expect(metaPublishError(400, { code: 190, message: 'Error validating access token' }, '', account)).toMatchObject({ code: 'ERR_TOKEN_EXPIRED', retryable: false })
    expect(metaPublishError(403, { code: 200, message: 'Permissions error' }, '', account)).toMatchObject({ code: 'ERR_PERMISSION_REVOKED', params: { page: 'Northwind Studio' } })
    expect(metaPublishError(400, { code: 4, message: 'Application request limit reached' }, '', account)).toMatchObject({ code: 'ERR_RATE_LIMITED', retryable: true })
    expect(metaPublishError(500, { code: 2, message: 'Service temporarily unavailable', is_transient: true }, '', account)).toMatchObject({ code: 'ERR_PROVIDER_UNAVAILABLE', retryable: true })
    expect(metaPublishError(400, { code: 100, message: 'Invalid parameter' }, '', account)).toMatchObject({ code: 'ERR_PLATFORM_REJECTED', params: { reason: 'Invalid parameter' } })
  })
  it('YouTube resumable offsets and Shorts descriptions', () => {
    expect(nextOffset('bytes=0-1048575')).toBe(1_048_576)
    expect(nextOffset(null)).toBe(0)
    expect(shortsDescription('Fall looks', true)).toBe('Fall looks\n\n#Shorts')
    expect(shortsDescription('Fall looks #shorts', true)).toBe('Fall looks #shorts')
    expect(shortsDescription('Fall looks', false)).toBe('Fall looks')
  })
  it('Facebook Reels are vertical videos up to 90 s', () => {
    expect(isReel(fakeMedia({ width: 1080, height: 1920, durationSec: 45 }))).toBe(true)
    expect(isReel(fakeMedia({ width: 1080, height: 1920, durationSec: 120 }))).toBe(false)
    expect(isReel(fakeMedia({ width: 1920, height: 1080, durationSec: 45 }))).toBe(false)
    expect(isReel(fakeMedia({ durationSec: 45 }))).toBe(false)
  })
})
