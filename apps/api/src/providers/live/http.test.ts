import { describe, expect, it } from 'vitest'
import { providerErrorFor, retryAfterMs } from './http.js'

describe('provider HTTP error mapping', () => {
  it('401 → reauth, 429 → rate limited (retryable), 5xx → unavailable (retryable), 4xx → rejected', () => {
    expect(providerErrorFor(401, 'x')).toMatchObject({ code: 'ERR_REAUTH_REQUIRED', retryable: false, providerStatus: 401 })
    expect(providerErrorFor(429, 'x', 5000)).toMatchObject({ code: 'ERR_RATE_LIMITED', retryable: true, params: { retryAfterMs: 5000 } })
    expect(providerErrorFor(503, 'x')).toMatchObject({ code: 'ERR_PROVIDER_UNAVAILABLE', retryable: true, providerStatus: 503 })
    expect(providerErrorFor(400, 'bad caption')).toMatchObject({ code: 'ERR_PLATFORM_REJECTED', retryable: false, params: { reason: 'bad caption' } })
  })
  it('parses Retry-After seconds and caps it', () => {
    expect(retryAfterMs('3')).toBe(3000)
    expect(retryAfterMs('9999')).toBe(60_000)
    expect(retryAfterMs(null)).toBeUndefined()
  })
})
