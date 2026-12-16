import { describe, expect, it } from 'vitest'
import { parseRange } from './media-proxy.controller.js'
import { MEDIA_TOKEN_TTL_MS, signMediaToken, verifyMediaToken } from './media-token.js'

const SECRET = 'unit-test-media-secret-0123456789'
const NOW = Date.parse('2025-11-21T15:40:00Z')
const payload = { ws: 'ws_northwind', fileId: 'f_autumn', targetId: 'job_fx_media', exp: NOW + MEDIA_TOKEN_TTL_MS }

describe('media tokens', () => {
  it('round-trips a signed payload', () => {
    const token = signMediaToken(SECRET, payload)
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/)
    expect(verifyMediaToken(SECRET, token, NOW)).toEqual(payload)
  })

  it('lives 60 minutes (TikTok pulls for up to an hour)', () => {
    expect(MEDIA_TOKEN_TTL_MS).toBe(60 * 60_000)
    const token = signMediaToken(SECRET, payload)
    expect(verifyMediaToken(SECRET, token, NOW + MEDIA_TOKEN_TTL_MS - 1)).not.toBeNull()
    expect(verifyMediaToken(SECRET, token, NOW + MEDIA_TOKEN_TTL_MS)).toBeNull()
  })

  it('rejects tampering: payload, signature, secret, shape', () => {
    const token = signMediaToken(SECRET, payload)
    const [body, sig] = token.split('.') as [string, string]
    const forged = Buffer.from(JSON.stringify({ ...payload, fileId: 'f_founders' })).toString('base64url')
    expect(verifyMediaToken(SECRET, `${forged}.${sig}`, NOW)).toBeNull()
    expect(verifyMediaToken(SECRET, `${body}.${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`, NOW)).toBeNull()
    expect(verifyMediaToken('another-secret-0123456789abcdef', token, NOW)).toBeNull()
    expect(verifyMediaToken(SECRET, 'not-a-token', NOW)).toBeNull()
    expect(verifyMediaToken(SECRET, `${body}`, NOW)).toBeNull()
    // Validly signed but not a media payload.
    expect(verifyMediaToken(SECRET, signMediaToken(SECRET, { hello: 'world' } as never), NOW)).toBeNull()
  })
})

describe('parseRange', () => {
  it('parses single byte ranges', () => {
    expect(parseRange(undefined, 1000)).toBeNull()
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 })
    expect(parseRange('bytes=900-', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=990-5000', 1000)).toEqual({ start: 990, end: 999 })
  })
  it('flags unsatisfiable ranges and ignores what it cannot parse', () => {
    expect(parseRange('bytes=1000-', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=50-10', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=-0', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=0-1,5-9', 1000)).toBeNull()
    expect(parseRange('items=0-1', 1000)).toBeNull()
  })
})
