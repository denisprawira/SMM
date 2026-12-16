import { Injectable } from '@nestjs/common'
import { firstNameOf, initialsOf, round2, type Session } from '@smm/shared'
import { notFound } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import { AppConfig } from '../../config/env.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly cfg: AppConfig,
  ) {}

  /** `GET /api/session` (DESIGN §5.3 "Session"). */
  async get(ctx: RequestContext): Promise<Session> {
    const [user, workspace, members, connectedAccounts, drive, failedJobs] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: ctx.userId } }),
      this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId } }),
      this.prisma.membership.count({ where: { workspaceId: ctx.workspaceId, removedAt: null } }),
      this.prisma.socialAccount.count({ where: { workspaceId: ctx.workspaceId, deletedAt: null } }),
      this.prisma.driveConnection.findUnique({ where: { workspaceId: ctx.workspaceId } }),
      this.prisma.publishTarget.count({ where: { workspaceId: ctx.workspaceId, status: 'failed', post: { deletedAt: null } } }),
    ])
    if (!user || !workspace) throw notFound('Your workspace no longer exists.')
    return {
      user: { id: user.id, firstName: firstNameOf(user.name), name: user.name, initials: initialsOf(user.name), email: user.email },
      workspace: {
        id: workspace.id,
        name: workspace.name,
        initial: workspace.name.trim().charAt(0).toUpperCase(),
        plan: workspace.planLabel,
        members,
        connectedAccounts,
        timeZone: workspace.timeZone,
        weekStart: workspace.weekStart,
        stagger: workspace.stagger,
      },
      drive: drive
        ? { email: drive.googleEmail, usedTb: round2(Number(drive.storageUsageBytes) / 1e12), totalTb: Number(drive.storageLimitBytes) / 1e12, connected: drive.connected }
        : { email: '', usedTb: 0, totalTb: 0, connected: false },
      failedJobs,
      role: ctx.role,
      clock: this.clock.info(workspace.timeZone),
      providerMode: this.cfg.providerMode,
    }
  }
}
