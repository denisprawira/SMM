import { describe, expect, it } from 'vitest'
import { loadConfig } from './env.js'

const KEY = `base64:${Buffer.alloc(32, 7).toString('base64')}`
const base = { TOKEN_ENCRYPTION_KEY: KEY, MEDIA_PROXY_SECRET: 'a-long-enough-media-secret' }

describe('loadConfig', () => {
  it('defaults: sandbox, fixed clock at the Figma now, port 3100', () => {
    const cfg = loadConfig(base)
    expect(cfg.env).toMatchObject({ PORT: 3100, PROVIDER_MODE: 'sandbox', CLOCK_MODE: 'fixed', CLOCK_NOW: '2025-11-21T15:40:00.000Z', QUEUE_PREFIX: 'relay', APP_ROLE: 'all', META_GRAPH_VERSION: 'v27.0' })
    expect(cfg.allowedOrigins).toEqual(['http://localhost:5173'])
    expect(cfg.encryptionKeys).toHaveLength(1)
    expect(cfg.warnings).toEqual([])
  })

  it('refuses sandbox settings in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/PROVIDER_MODE=sandbox is not allowed in production/)
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PROVIDER_MODE: 'live', CLOCK_MODE: 'system', AUTH_SANDBOX_AUTOLOGIN: 'true' })).toThrow(/AUTH_SANDBOX_AUTOLOGIN/)
  })

  it('live mode needs provider credentials and the system clock', () => {
    expect(() => loadConfig({ ...base, PROVIDER_MODE: 'live', CLOCK_MODE: 'system' })).toThrow(/GOOGLE_CLIENT_ID/)
    expect(() => loadConfig({ ...base, PROVIDER_MODE: 'live', CLOCK_MODE: 'fixed' })).toThrow(/only allowed with PROVIDER_MODE=sandbox/)
    const creds = { GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 'g', TIKTOK_CLIENT_KEY: 't', TIKTOK_CLIENT_SECRET: 't', META_APP_ID: 'm', META_APP_SECRET: 'm' }
    expect(loadConfig({ ...base, ...creds, PROVIDER_MODE: 'live', CLOCK_MODE: 'system' }).providerMode).toBe('live')
  })

  it('autologin only in sandbox, never in production', () => {
    expect(loadConfig({ ...base, AUTH_SANDBOX_AUTOLOGIN: 'true' }).autologin).toBe(true)
    expect(loadConfig({ ...base, AUTH_SANDBOX_AUTOLOGIN: 'false' }).autologin).toBe(false)
  })

  it('weak secrets: dev falls back with a warning, production refuses', () => {
    const dev = loadConfig({ TOKEN_ENCRYPTION_KEY: 'base64:REPLACE_WITH_32_RANDOM_BYTES_BASE64', MEDIA_PROXY_SECRET: 'REPLACE_ME' })
    expect(dev.warnings).toHaveLength(2)
    expect(dev.encryptionKeys[0]!.key).toHaveLength(32)
    const creds = { GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 'g', TIKTOK_CLIENT_KEY: 't', TIKTOK_CLIENT_SECRET: 't', META_APP_ID: 'm', META_APP_SECRET: 'm' }
    expect(() => loadConfig({ ...creds, NODE_ENV: 'production', PROVIDER_MODE: 'live', CLOCK_MODE: 'system', MEDIA_PROXY_SECRET: 'x'.repeat(20) })).toThrow(/TOKEN_ENCRYPTION_KEY/)
  })

  it('key rotation list: first key encrypts', () => {
    const k2 = Buffer.alloc(32, 2).toString('base64')
    const k1 = Buffer.alloc(32, 1).toString('base64')
    const cfg = loadConfig({ ...base, TOKEN_ENCRYPTION_KEYS: `k2:${k2},k1:${k1}` })
    expect(cfg.encryptionKeys.map((k) => k.id)).toEqual(['k2', 'k1'])
  })

  it('reports every invalid variable', () => {
    expect(() => loadConfig({ ...base, PORT: 'abc', CLOCK_MODE: 'later' })).toThrow(/PORT[\s\S]*CLOCK_MODE/)
  })
})
