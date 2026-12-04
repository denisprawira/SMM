import { randomBytes } from 'node:crypto'
import { Controller, Get, HttpCode, Logger, Post, Query, Req, Res } from '@nestjs/common'
import { AuthStartQuerySchema, DevLoginBodySchema, DevLoginQuerySchema, type AuthStartQuery } from '@smm/shared'
import type { Request, Response } from 'express'
import { notFound } from '../common/app-errors.js'
import { Public } from '../common/public.decorator.js'
import { SandboxOnly } from '../common/sandbox.guard.js'
import { ZBody, ZQuery } from '../common/zod.decorators.js'
import { AppConfig } from '../config/env.js'
import { ClockService } from '../infra/clock/clock.service.js'
import { PrismaService } from '../infra/prisma/prisma.service.js'
import { AuthService } from './auth.service.js'
import { GoogleSigninClient } from './google-signin.client.js'
import { OAuthStateService, pkcePair } from './oauth-state.service.js'
import { SANDBOX_OWNER_ID } from './session.guard.js'

/** Auth endpoints #2–#5 (DESIGN §3.2–§3.3). */
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name)

  constructor(
    private readonly auth: AuthService,
    private readonly google: GoogleSigninClient,
    private readonly states: OAuthStateService,
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly cfg: AppConfig,
  ) {}

  /** #2 → 302 to Google (or back to /sign-in when Google sign-in is not configured). */
  @Public()
  @Get('google/start')
  async googleStart(@ZQuery(AuthStartQuerySchema) q: AuthStartQuery, @Req() req: Request, @Res() res: Response) {
    if (!this.google.configured) return res.redirect(302, this.signIn('google_not_configured', q.redirect))
    const { verifier, challenge } = pkcePair()
    const state = await this.states.create({ purpose: 'signin', codeVerifier: verifier, payload: { redirect: this.auth.safeRedirect(q.redirect) } }, { req, res })
    return res.redirect(302, this.google.authorizeUrl(state.id, challenge))
  }

  /** #3 → consume state, verify the id_token, upsert the user, accept a pending invite, set the cookie, 302. */
  @Public()
  @Get('google/callback')
  async googleCallback(@Query() q: Record<string, string | undefined>, @Req() req: Request, @Res() res: Response) {
    // Bound to this browser (relay_oauth cookie): a code+state minted elsewhere can't sign this browser in.
    const state = q.state ? await this.states.consume(q.state, 'signin', { req }) : null
    const redirect = this.auth.safeRedirect((state?.payload as { redirect?: string } | null)?.redirect)
    if (!state || !q.code || q.error) return res.redirect(302, this.signIn(q.error ? 'denied' : 'invalid_state', redirect))
    let identity
    try {
      identity = await this.google.exchange(q.code, state.codeVerifier ?? '')
    } catch (e) {
      this.logger.warn(`Google sign-in failed: ${(e as Error).message}`)
      return res.redirect(302, this.signIn('google_failed', redirect))
    }
    const userId = await this.upsertGoogleUser(identity)
    const session = userId ? await this.auth.createSession(userId, null, req.headers['user-agent']) : null
    if (!session) return res.redirect(302, this.signIn('no_workspace', redirect))
    this.auth.setCookie(res, session.token)
    return res.redirect(302, this.cfg.publicUrl(redirect))
  }

  /** #4 sandbox only: session for `userId ?? usr_maya`. */
  @Public()
  @SandboxOnly()
  @Post('dev-login')
  @HttpCode(204)
  async devLogin(@ZBody(DevLoginBodySchema.optional().default({})) body: { userId?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const session = await this.auth.createSession(body.userId ?? SANDBOX_OWNER_ID, null, req.headers['user-agent'])
    if (!session) throw notFound(`No active user with id “${body.userId ?? SANDBOX_OWNER_ID}”.`)
    this.auth.setCookie(res, session.token)
  }

  /** #4 (GET) sandbox only: same, then 302 to `redirect` (the sign-in page's "Continue as Maya Rahman"). */
  @Public()
  @SandboxOnly()
  @Get('dev-login')
  async devLoginRedirect(@ZQuery(DevLoginQuerySchema) q: { redirect?: string; userId?: string }, @Req() req: Request, @Res() res: Response) {
    const session = await this.auth.createSession(q.userId ?? SANDBOX_OWNER_ID, null, req.headers['user-agent'])
    if (!session) return res.redirect(302, this.signIn('no_workspace', q.redirect))
    this.auth.setCookie(res, session.token)
    return res.redirect(302, this.cfg.publicUrl(this.auth.safeRedirect(q.redirect)))
  }

  /** #5 → delete the session, clear the cookie. */
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.destroySession(this.auth.tokenFrom(req))
    this.auth.clearCookie(res)
  }

  private signIn(error: string, redirect?: string) {
    const params = new URLSearchParams({ error })
    if (redirect && redirect !== '/') params.set('redirect', redirect)
    return this.cfg.publicUrl(`/sign-in?${params}`)
  }

  /**
   * Find the user by Google subject, else by verified email (users created by an invite); accept a pending invite
   * for that email on first sign-in. Returns null when the person has neither a membership nor an invite.
   */
  private async upsertGoogleUser(id: { sub: string; email: string; emailVerified: boolean; name: string }): Promise<string | null> {
    const now = this.clock.now()
    let user = await this.prisma.user.findUnique({ where: { googleSub: id.sub } })
    if (!user && id.emailVerified) {
      user = await this.prisma.user.findUnique({ where: { email: id.email } })
      if (user) user = await this.prisma.user.update({ where: { id: user.id }, data: { googleSub: id.sub } })
    }
    const invites = id.emailVerified ? await this.prisma.invite.findMany({ where: { email: id.email, acceptedAt: null, revokedAt: null }, orderBy: { invitedAt: 'desc' } }) : []
    if (!user && invites.length === 0) return null
    if (!user) user = await this.prisma.user.create({ data: { id: `usr_${randomBytes(5).toString('hex')}`, email: id.email, name: id.name, googleSub: id.sub } })
    for (const inv of invites) {
      const existing = await this.prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: inv.workspaceId, userId: user.id } } })
      await this.prisma.$transaction([
        existing
          ? this.prisma.membership.update({ where: { id: existing.id }, data: { removedAt: null, role: inv.role, accessAll: inv.accessAll, accessAccountIds: inv.accessAccountIds } })
          : this.prisma.membership.create({ data: { workspaceId: inv.workspaceId, userId: user.id, role: inv.role, accessAll: inv.accessAll, accessAccountIds: inv.accessAccountIds, createdAt: now } }),
        this.prisma.invite.update({ where: { id: inv.id }, data: { acceptedAt: now } }),
      ])
    }
    return user.id
  }
}

