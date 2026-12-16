import { Controller, Get, HttpCode, Inject, Patch, Post, Req, Res } from '@nestjs/common'
import { ClockInfoSchema, DevClockBodySchema, SandboxScenarioPatchSchema, type ClockInfo, type DevClockBody, type SandboxScenario } from '@smm/shared'
import type { Request, Response } from 'express'
import { badRequest } from '../../common/app-errors.js'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxOnly } from '../../common/sandbox.guard.js'
import { ZBody } from '../../common/zod.decorators.js'
import { AuthService } from '../../auth/auth.service.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { TokenCipher } from '../../infra/crypto/token-cipher.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { QUEUES, type Queues } from '../../infra/queue/queue.module.js'
import { SandboxScenarioService } from '../../providers/sandbox/scenario.js'
import { seedAll, SEED_NOW } from '../../seed/index.js'
import { PublishScheduler } from '../publishing/core/publish-scheduler.service.js'

/** Sandbox-only developer endpoints #63–#65 (404 in live mode / production). */
@SandboxOnly()
@Controller('dev')
export class DevController {
  constructor(
    private readonly clock: ClockService,
    private readonly prisma: PrismaService,
    private readonly cipher: TokenCipher,
    private readonly scheduler: PublishScheduler,
    private readonly scenario: SandboxScenarioService,
    private readonly auth: AuthService,
    @Inject(QUEUES) private readonly queues: Queues,
  ) {}

  /** #63 */
  @Get('clock')
  @ResponseSchema(ClockInfoSchema)
  async getClock(@Ctx() ctx: RequestContext): Promise<ClockInfo> {
    return this.clock.info(await this.workspaceTz(ctx))
  }

  /** #63 — set `now`, advance by `advanceMinutes`, and/or switch fixed ↔ offset; then arm what became due. */
  @Post('clock')
  @HttpCode(200)
  @ResponseSchema(ClockInfoSchema)
  async setClock(@Ctx() ctx: RequestContext, @ZBody(DevClockBodySchema) body: DevClockBody): Promise<ClockInfo> {
    if (body.now === undefined && body.advanceMinutes === undefined && body.mode === undefined) throw badRequest('Send now, advanceMinutes or mode.')
    const base = body.now ? Date.parse(body.now) : this.clock.nowMs()
    const now = new Date(base + (body.advanceMinutes ?? 0) * 60_000)
    await this.clock.set({ now, ...(body.mode ? { mode: body.mode } : {}) })
    // Targets that became due fire now (existing delayed jobs were timed against the old clock); the sweep arms the
    // rest of the 24 h horizon.
    await this.scheduler.rearmDue()
    await this.scheduler.requestSweep()
    return this.clock.info(await this.workspaceTz(ctx))
  }

  /** #64 — truncate + seed + empty the queues + reset the clock; the caller gets a fresh session cookie. */
  @Post('reseed')
  @Roles('admin')
  @HttpCode(204)
  async reseed(@Ctx() ctx: RequestContext, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.clock.reset()
    for (const q of Object.values(this.queues)) await q.obliterate({ force: true })
    await seedAll(this.prisma, { cipher: this.cipher, now: SEED_NOW })
    const session = await this.auth.createSession(ctx.userId, null, req.headers['user-agent'])
    if (session) this.auth.setCookie(res, session.token)
    else this.auth.clearCookie(res)
  }

  /** #65 — patch the workspace sandbox scenario. */
  @Patch('scenario')
  @Roles('admin')
  async patchScenario(@Ctx() ctx: RequestContext, @ZBody(SandboxScenarioPatchSchema) body: Partial<SandboxScenario>): Promise<SandboxScenario> {
    return this.scenario.patch(ctx.workspaceId, body)
  }

  private async workspaceTz(ctx: RequestContext) {
    const ws = await this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { timeZone: true } })
    return ws?.timeZone ?? 'UTC'
  }
}
