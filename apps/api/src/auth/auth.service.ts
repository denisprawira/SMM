import { Injectable } from '@nestjs/common'
import type { Request, Response } from 'express'
import { AppConfig } from '../config/env.js'
import { ClockService } from '../infra/clock/clock.service.js'
import { PrismaService } from '../infra/prisma/prisma.service.js'
import { randomToken, sha256Hex } from './oauth-state.service.js'

export const SESSION_COOKIE = 'relay_session'
/** On HTTPS the cookie uses the `__Host-` prefix (Secure, Path=/, no Domain). */
export const SECURE_SESSION_COOKIE = '__Host-relay_session'
/** `lastSeenAt` / `User.lastActiveAt` are refreshed at most this often. */
export const SESSION_TOUCH_MS = 5 * 60_000

/** Opaque DB sessions (DESIGN §3.1): the cookie holds 32 random bytes; the DB stores only sha256(token). */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly cfg: AppConfig,
  ) {}

  /** The user's most recent active workspace, or null. */
  async defaultWorkspaceId(userId: string): Promise<string | null> {
    const m = await this.prisma.membership.findFirst({ where: { userId, removedAt: null }, orderBy: { createdAt: 'desc' }, select: { workspaceId: true } })
    return m?.workspaceId ?? null
  }

  /** New session for a user with an active membership. Returns the raw cookie token. */
  async createSession(userId: string, workspaceId?: string | null, userAgent?: string): Promise<{ token: string; sessionId: string; workspaceId: string } | null> {
    const ws = workspaceId ?? (await this.defaultWorkspaceId(userId))
    if (!ws) return null
    const member = await this.prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: ws, userId } } })
    if (!member || member.removedAt) return null
    const token = randomToken(32)
    const now = this.clock.now()
    const session = await this.prisma.authSession.create({
      data: { id: sha256Hex(token), userId, workspaceId: ws, createdAt: now, lastSeenAt: now, expiresAt: new Date(now.getTime() + this.cfg.sessionTtlMs), userAgent: userAgent?.slice(0, 500) ?? null },
    })
    await this.prisma.user.update({ where: { id: userId }, data: { lastActiveAt: now } })
    return { token, sessionId: session.id, workspaceId: ws }
  }

  async destroySession(token: string | undefined) {
    if (!token) return
    await this.prisma.authSession.deleteMany({ where: { id: sha256Hex(token) } })
  }

  get cookieName() {
    return this.cfg.secureCookies ? SECURE_SESSION_COOKIE : SESSION_COOKIE
  }

  /** Raw session token from the request cookie, if any. */
  tokenFrom(req: Request): string | undefined {
    return (req.cookies as Record<string, string> | undefined)?.[this.cookieName]
  }

  setCookie(res: Response, token: string) {
    res.cookie(this.cookieName, token, { httpOnly: true, sameSite: 'lax', path: '/', secure: this.cfg.secureCookies, maxAge: this.cfg.sessionTtlMs })
  }

  clearCookie(res: Response) {
    res.clearCookie(this.cookieName, { httpOnly: true, sameSite: 'lax', path: '/', secure: this.cfg.secureCookies })
  }

  /** Same-origin path for post-login redirects (anything else → "/"). */
  safeRedirect(path: string | undefined | null) {
    if (!path || !path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return '/'
    return path
  }
}
