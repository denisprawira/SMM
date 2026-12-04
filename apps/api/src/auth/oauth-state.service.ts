import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import type { Platform } from '@smm/shared'
import type { Request, Response } from 'express'
import { AppConfig } from '../config/env.js'
import { ClockService } from '../infra/clock/clock.service.js'
import { PrismaService } from '../infra/prisma/prisma.service.js'
import type { OAuthPurpose, OAuthState, Prisma } from '../generated/prisma/client.js'

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url')
export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')

/** PKCE S256 pair. */
export function pkcePair() {
  const verifier = randomToken(32)
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

const DEFAULT_TTL_MS = 10 * 60_000
/** Browser-binding cookie for OAuth round trips (login CSRF / connect-hijack defence, REVIEW F6). */
export const OAUTH_BIND_COOKIE = 'relay_oauth'
const BIND_TTL_MS = 30 * 60_000

type Http = { req: Request; res: Response }
const cookies = (req: Request) => (req.cookies ?? {}) as Record<string, string | undefined>
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/**
 * Single-use OAuth `state` rows (sign-in, Drive, social account connect/reconnect). Shared by auth, accounts, drive.
 *
 * Browser binding: pass `http` to `create()` for any flow that comes back through a public callback. It sets an
 * HttpOnly, SameSite=Lax cookie `relay_oauth=<nonce>` (one per browser, reused by concurrent flows) and stores
 * `sha256(nonce)` in `payload.bindHash`. `consume(id, purpose, { req })` then requires the same cookie, and with
 * `requireSessionUser` also that the signed-in user is `state.userId` (Lax cookies ride the provider's top-level
 * redirect back). Sandbox flows that complete through a queue job don't need it.
 */
@Injectable()
export class OAuthStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly cfg: AppConfig,
  ) {}

  async create(
    a: {
      purpose: OAuthPurpose
      platform?: Platform | null
      workspaceId?: string | null
      userId?: string | null
      codeVerifier?: string | null
      payload?: Prisma.InputJsonObject
      ttlMs?: number
      expiresAt?: Date
    },
    http?: Http,
  ): Promise<OAuthState> {
    let payload: Prisma.InputJsonObject = a.payload ?? {}
    if (http) {
      const bind = cookies(http.req)[OAUTH_BIND_COOKIE] ?? randomToken(24)
      http.res.cookie(OAUTH_BIND_COOKIE, bind, { httpOnly: true, sameSite: 'lax', path: '/api', secure: this.cfg.secureCookies, maxAge: BIND_TTL_MS })
      payload = { ...payload, bindHash: sha256Hex(bind) }
    }
    return this.prisma.oAuthState.create({
      data: {
        id: randomToken(32),
        purpose: a.purpose,
        platform: a.platform ?? null,
        workspaceId: a.workspaceId ?? null,
        userId: a.userId ?? null,
        codeVerifier: a.codeVerifier ?? null,
        payload,
        expiresAt: a.expiresAt ?? new Date(this.clock.nowMs() + (a.ttlMs ?? DEFAULT_TTL_MS)),
      },
    })
  }

  /**
   * Atomically consume an unexpired, unconsumed state of `purpose`; null when invalid, expired, used, or not bound to
   * this browser (`payload.bindHash` without the matching cookie) / not this user (`sessionUserId` mismatch).
   */
  async consume(id: string, purpose: OAuthPurpose | OAuthPurpose[], check: { req?: Request; sessionUserId?: string | null } = {}): Promise<OAuthState | null> {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(id)) return null
    const now = this.clock.now()
    const purposes = Array.isArray(purpose) ? purpose : [purpose]
    const row = await this.prisma.oAuthState.findUnique({ where: { id } })
    if (!row || !purposes.includes(row.purpose) || row.consumedAt || row.expiresAt <= now) return null
    const bindHash = (row.payload as { bindHash?: unknown } | null)?.bindHash
    if (typeof bindHash === 'string') {
      const cookie = check.req ? cookies(check.req)[OAUTH_BIND_COOKIE] : undefined
      if (!cookie || !sameHash(sha256Hex(cookie), bindHash)) return null
    }
    if (check.sessionUserId !== undefined && row.userId && row.userId !== check.sessionUserId) return null
    const r = await this.prisma.oAuthState.updateMany({ where: { id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } })
    return r.count ? { ...row, consumedAt: now } : null
  }

  /** Mark consumed without reading (cancel → late callbacks are ignored). */
  async invalidate(where: Prisma.OAuthStateWhereInput) {
    await this.prisma.oAuthState.updateMany({ where: { ...where, consumedAt: null }, data: { consumedAt: this.clock.now() } })
  }
}
