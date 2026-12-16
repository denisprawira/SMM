import { createHmac, timingSafeEqual } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { AppConfig } from '../../config/env.js'
import { ClockService } from '../../infra/clock/clock.service.js'

/**
 * Signed, short-lived pass-through URLs for platforms that can only *pull* media (TikTok photo `PULL_FROM_URL`,
 * Instagram `image_url`; DESIGN §6.6). Token = base64url(JSON payload) + "." + base64url(HMAC-SHA256(payload)), bound
 * to one workspace, file and target.
 *
 * TTL is 60 min (REVIEW W3-2): TikTok may keep pulling for up to an hour after the publish task starts. The proxy
 * never redirects (TikTok rejects 3xx) and must be served over HTTPS under the URL prefix verified in the TikTok app:
 * `${PUBLIC_URL}/api/media/`.
 */

export type MediaTokenPayload = { ws: string; fileId: string; targetId: string; exp: number }

export const MEDIA_TOKEN_TTL_MS = 60 * 60_000
const TOKEN_RE = /^[A-Za-z0-9_-]{16,1024}\.[A-Za-z0-9_-]{43}$/

const mac = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('base64url')

export function signMediaToken(secret: string, payload: MediaTokenPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${mac(secret, body)}`
}

/** Payload of a valid, unexpired token; null when malformed, tampered with or expired. */
export function verifyMediaToken(secret: string, token: string, nowMs: number): MediaTokenPayload | null {
  if (!TOKEN_RE.test(token)) return null
  const [body, sig] = token.split('.') as [string, string]
  const expected = Buffer.from(mac(secret, body))
  const given = Buffer.from(sig)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  let p: unknown
  try {
    p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  const o = p as Partial<MediaTokenPayload> | null
  if (!o || typeof o.ws !== 'string' || typeof o.fileId !== 'string' || typeof o.targetId !== 'string' || typeof o.exp !== 'number') return null
  if (o.exp <= nowMs) return null
  return { ws: o.ws, fileId: o.fileId, targetId: o.targetId, exp: o.exp }
}

/** Mints pull URLs for the publish pipeline (`PublishContext.pullUrl`) and verifies them in the media proxy. */
@Injectable()
export class MediaTokenService {
  constructor(
    private readonly cfg: AppConfig,
    private readonly clock: ClockService,
  ) {}

  mint(a: { workspaceId: string; fileId: string; targetId: string }, ttlMs = MEDIA_TOKEN_TTL_MS): string {
    return signMediaToken(this.cfg.mediaProxySecret, { ws: a.workspaceId, fileId: a.fileId, targetId: a.targetId, exp: this.clock.nowMs() + ttlMs })
  }

  /** `${MEDIA_PUBLIC_URL ?? PUBLIC_URL}/api/media/<token>` */
  url(a: { workspaceId: string; fileId: string; targetId: string }, ttlMs = MEDIA_TOKEN_TTL_MS): string {
    return this.cfg.mediaUrl(`/api/media/${this.mint(a, ttlMs)}`)
  }

  verify(token: string): MediaTokenPayload | null {
    return verifyMediaToken(this.cfg.mediaProxySecret, token, this.clock.nowMs())
  }
}
