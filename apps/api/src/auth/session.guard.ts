import { Injectable, Logger, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { Role } from '@smm/shared'
import type { Response } from 'express'
import { unauthenticated } from '../common/app-errors.js'
import { IS_PUBLIC } from '../common/public.decorator.js'
import type { RequestContext, RequestWithContext } from '../common/request-context.js'
import { AppConfig } from '../config/env.js'
import { ClockService } from '../infra/clock/clock.service.js'
import { PrismaService } from '../infra/prisma/prisma.service.js'
import { AuthService, SESSION_TOUCH_MS } from './auth.service.js'
import { sha256Hex } from './oauth-state.service.js'

/** Seeded owner used by sandbox autologin. */
export const SANDBOX_OWNER_ID = 'usr_maya'

/**
 * Global guard: cookie → `AuthSession` → `User` + active `Membership` → `req.ctx` (DESIGN §3.1). `@Public()` opts
 * out. With `AUTH_SANDBOX_AUTOLOGIN` (sandbox, non-production) a request without a valid session becomes the
 * seeded owner and gets a fresh cookie.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  private readonly logger = new Logger(SessionGuard.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly cfg: AppConfig,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true
    const req = context.switchToHttp().getRequest<RequestWithContext>()
    const res = context.switchToHttp().getResponse<Response>()
    const token = this.auth.tokenFrom(req)
    const ctx = (token && (await this.resolve(token, res))) || (this.cfg.autologin ? await this.autologin(req, res) : null)
    if (!ctx) throw unauthenticated()
    req.ctx = ctx
    return true
  }

  /**
   * Valid session → context. Sliding expiry: at most every 5 min `lastSeenAt`/`expiresAt`/`User.lastActiveAt` move
   * forward and (with `res`) the cookie is re-issued with a fresh Max-Age. Expired or orphaned sessions are deleted.
   */
  async resolve(token: string, res?: Response): Promise<RequestContext | null> {
    const id = sha256Hex(token)
    const session = await this.prisma.authSession.findUnique({ where: { id } })
    if (!session) return null
    const now = this.clock.nowMs()
    if (session.expiresAt.getTime() <= now) {
      await this.prisma.authSession.deleteMany({ where: { id } })
      return null
    }
    const member = await this.prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: session.workspaceId, userId: session.userId } } })
    if (!member || member.removedAt) {
      await this.prisma.authSession.deleteMany({ where: { id } })
      return null
    }
    if (now - session.lastSeenAt.getTime() >= SESSION_TOUCH_MS) {
      const at = new Date(now)
      await this.prisma.authSession.update({ where: { id }, data: { lastSeenAt: at, expiresAt: new Date(now + this.cfg.sessionTtlMs) } })
      await this.prisma.user.update({ where: { id: session.userId }, data: { lastActiveAt: at } })
      if (res) this.auth.setCookie(res, token)
    }
    return {
      userId: session.userId,
      workspaceId: session.workspaceId,
      role: member.role as Role,
      membershipId: member.id,
      sessionId: id,
      accessAll: member.role === 'owner' || member.role === 'admin' || member.accessAll,
      accessAccountIds: member.accessAccountIds,
    }
  }

  private async autologin(req: RequestWithContext, res: Response): Promise<RequestContext | null> {
    const created = await this.auth.createSession(SANDBOX_OWNER_ID, null, req.headers['user-agent'])
    if (!created) {
      this.logger.warn(`Sandbox autologin: ${SANDBOX_OWNER_ID} has no active membership (run the seed)`)
      return null
    }
    this.auth.setCookie(res, created.token)
    return this.resolve(created.token)
  }
}
