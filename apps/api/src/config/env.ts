import { createHash } from 'node:crypto'
import { z } from 'zod'

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1')
const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined))

export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3100),
  PUBLIC_URL: z.url().default('http://localhost:5173'),
  WEB_ORIGIN: z.url().default('http://localhost:5173'),
  /** Optional public base for media pull URLs (platforms download from it); defaults to PUBLIC_URL. Local dev: a tunnel to the API. */
  MEDIA_PUBLIC_URL: optional,
  DATABASE_URL: z.string().min(1).default('postgresql://relay:relay@localhost:5432/relay'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  QUEUE_PREFIX: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).default('relay'),
  APP_ROLE: z.enum(['all', 'api', 'worker']).default('all'),
  PROVIDER_MODE: z.enum(['sandbox', 'live']).default('sandbox'),
  CLOCK_MODE: z.enum(['system', 'fixed', 'offset']).default('fixed'),
  CLOCK_NOW: z.iso.datetime({ offset: true }).default('2025-11-21T15:40:00.000Z'),
  AUTH_SANDBOX_AUTOLOGIN: bool,
  SANDBOX_LATENCY: z.enum(['off', 'mock']).default('off'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** off | log | strict — response contract checks (strict = 500 on mismatch; the e2e harness uses it). */
  RESPONSE_VALIDATION: z.enum(['off', 'log', 'strict']).optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  TOKEN_ENCRYPTION_KEY: optional,
  /** Rotation: `k2:<base64>,k1:<base64>` — the FIRST entry encrypts, every entry decrypts. */
  TOKEN_ENCRYPTION_KEYS: optional,
  MEDIA_PROXY_SECRET: optional,
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  TIKTOK_CLIENT_KEY: optional,
  TIKTOK_CLIENT_SECRET: optional,
  /** true once the TikTok app has passed the Content Posting audit. Until then every post goes out as SELF_ONLY. */
  TIKTOK_APP_AUDITED: bool,
  META_APP_ID: optional,
  META_APP_SECRET: optional,
  META_GRAPH_VERSION: z.string().default('v27.0'),
  SLACK_BOT_TOKEN: optional,
})
export type Env = z.infer<typeof EnvSchema>

export type EncryptionKey = { id: string; key: Buffer }

/** Parsed, validated configuration. One instance per process (`ConfigModule` provides it). */
export class AppConfig {
  readonly env: Env
  readonly encryptionKeys: EncryptionKey[]
  readonly mediaProxySecret: string
  readonly warnings: string[] = []

  constructor(env: Env) {
    this.env = env
    this.encryptionKeys = this.parseKeys()
    this.mediaProxySecret = this.parseMediaSecret()
    this.enforce()
  }

  get isProduction() {
    return this.env.NODE_ENV === 'production'
  }
  get isTest() {
    return this.env.NODE_ENV === 'test'
  }
  get isSandbox() {
    return this.env.PROVIDER_MODE === 'sandbox'
  }
  get providerMode() {
    return this.env.PROVIDER_MODE
  }
  get runsWorkers() {
    return this.env.APP_ROLE !== 'api'
  }
  get runsApi() {
    return this.env.APP_ROLE !== 'worker'
  }
  get autologin() {
    return this.isSandbox && !this.isProduction && this.env.AUTH_SANDBOX_AUTOLOGIN
  }
  get sandboxLatency() {
    return this.isSandbox && this.env.SANDBOX_LATENCY === 'mock'
  }
  get responseValidation(): 'off' | 'log' | 'strict' {
    return this.env.RESPONSE_VALIDATION ?? (this.isProduction ? 'off' : 'log')
  }
  /** Origins accepted by the CSRF origin check. */
  get allowedOrigins(): string[] {
    return [...new Set([new URL(this.env.WEB_ORIGIN).origin, new URL(this.env.PUBLIC_URL).origin])]
  }
  get secureCookies() {
    return new URL(this.env.PUBLIC_URL).protocol === 'https:'
  }
  get sessionTtlMs() {
    return this.env.SESSION_TTL_DAYS * 86_400_000
  }
  /** `${PUBLIC_URL}/api/…` — OAuth redirect URIs. */
  publicUrl(path: string) {
    return new URL(path, this.env.PUBLIC_URL).toString()
  }
  /** Media pull URLs (`/api/media/…`): platforms such as Instagram download from them, so they must be reachable from the internet. */
  mediaUrl(path: string) {
    return new URL(path, this.env.MEDIA_PUBLIC_URL ?? this.env.PUBLIC_URL).toString()
  }

  private parseKeys(): EncryptionKey[] {
    const decode = (raw: string) => Buffer.from(raw.replace(/^base64:/, ''), 'base64')
    const keys: EncryptionKey[] = []
    if (this.env.TOKEN_ENCRYPTION_KEYS) {
      for (const entry of this.env.TOKEN_ENCRYPTION_KEYS.split(',')) {
        const i = entry.indexOf(':')
        if (i <= 0) throw new Error('TOKEN_ENCRYPTION_KEYS entries must look like `<keyId>:<base64 key>`')
        keys.push({ id: entry.slice(0, i).trim(), key: decode(entry.slice(i + 1).trim()) })
      }
    } else if (this.env.TOKEN_ENCRYPTION_KEY) {
      keys.push({ id: 'k1', key: decode(this.env.TOKEN_ENCRYPTION_KEY) })
    }
    const valid = keys.length > 0 && keys.every((k) => k.key.length === 32 && /^[A-Za-z0-9_-]+$/.test(k.id))
    if (valid) return keys
    if (this.isProduction) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 random bytes, base64 (openssl rand -base64 32)')
    this.warnings.push('TOKEN_ENCRYPTION_KEY is missing or not 32 bytes — using an insecure development key')
    return [{ id: 'dev', key: createHash('sha256').update('relay-insecure-development-key').digest() }]
  }

  private parseMediaSecret() {
    const s = this.env.MEDIA_PROXY_SECRET
    if (s && s !== 'REPLACE_ME' && s.length >= 16) return s
    if (this.isProduction) throw new Error('MEDIA_PROXY_SECRET must be set (at least 16 characters)')
    this.warnings.push('MEDIA_PROXY_SECRET is missing — using an insecure development secret')
    return 'relay-insecure-development-media-secret'
  }

  private enforce() {
    const e = this.env
    const problems: string[] = []
    if (this.isProduction) {
      if (e.PROVIDER_MODE === 'sandbox') problems.push('PROVIDER_MODE=sandbox is not allowed in production')
      if (e.CLOCK_MODE !== 'system') problems.push('CLOCK_MODE must be system in production')
      if (e.AUTH_SANDBOX_AUTOLOGIN) problems.push('AUTH_SANDBOX_AUTOLOGIN must be off in production')
    }
    if (e.PROVIDER_MODE === 'live') {
      if (e.CLOCK_MODE !== 'system') problems.push('CLOCK_MODE=fixed/offset is only allowed with PROVIDER_MODE=sandbox')
      const pairs: [string, string | undefined, string | undefined][] = [
        ['GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET', e.GOOGLE_CLIENT_ID, e.GOOGLE_CLIENT_SECRET],
        ['TIKTOK_CLIENT_KEY/TIKTOK_CLIENT_SECRET', e.TIKTOK_CLIENT_KEY, e.TIKTOK_CLIENT_SECRET],
        ['META_APP_ID/META_APP_SECRET', e.META_APP_ID, e.META_APP_SECRET],
      ]
      for (const [name, a, b] of pairs) if (!a || !b) problems.push(`PROVIDER_MODE=live needs ${name}`)
    }
    if (problems.length) throw new Error(`Invalid configuration:\n  - ${problems.join('\n  - ')}`)
  }
}

/** Parse `process.env` (or a test override) into an `AppConfig`; throws with every problem listed. */
export function loadConfig(source: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(source)
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    throw new Error(`Invalid environment:\n  - ${lines.join('\n  - ')}`)
  }
  return new AppConfig(parsed.data)
}
