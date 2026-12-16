import { Injectable } from '@nestjs/common'
import { addDaysIso, dateInZone, zonedInstant, type CalendarPost } from '@smm/shared'
import type { CalendarPostsQuery, RescheduleBody } from '@smm/shared/calendar'
import type { RequestContext } from '../../common/request-context.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { TargetTransitionsService } from '../publishing/core/target-transitions.service.js'
import { POST_DTO_INCLUDE, toCalendarPost } from '../publishing/core/target-dto.js'

function weekDay(start: string) {
  return start === 'sunday' ? 0 : start === 'saturday' ? 6 : 1
}

function monthGridRange(month: string, weekStart: string) {
  const [year, monthNumber] = month.split('-').map(Number) as [number, number]
  const first = `${month}-01`
  const firstDay = new Date(Date.parse(`${first}T00:00:00Z`)).getUTCDay()
  const from = addDaysIso(first, -((firstDay - weekDay(weekStart) + 7) % 7))
  const last = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10)
  const lastDay = new Date(Date.parse(`${last}T00:00:00Z`)).getUTCDay()
  const to = addDaysIso(last, (weekDay(weekStart) + 6 - lastDay + 7) % 7)
  return { from, to }
}

/** Calendar endpoints #33–#39 (DESIGN §5.3). */
@Injectable()
export class CalendarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transitions: TargetTransitionsService,
  ) {}

  /** #33. Include every active timed target for posts with at least one target in the workspace-local month grid. */
  async posts(ctx: Pick<RequestContext, 'workspaceId'>, q: CalendarPostsQuery): Promise<CalendarPost[]> {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: ctx.workspaceId }, select: { weekStart: true } })
    const { from, to } = monthGridRange(q.month, ws.weekStart)
    // Post dates are interpreted in each post's zone. Two days on either side safely cover the catalog's UTC offsets.
    const lower = zonedInstant(addDaysIso(from, -2), 0, 'UTC')
    const upper = zonedInstant(addDaysIso(to, 3), 0, 'UTC')
    const rows = await this.prisma.post.findMany({
      where: {
        workspaceId: ctx.workspaceId,
        deletedAt: null,
        targets: { some: { status: { not: 'cancelled' }, scheduledAt: { gte: lower, lt: upper } } },
      },
      include: {
        ...POST_DTO_INCLUDE,
        targets: {
          where: { status: { not: 'cancelled' }, scheduledAt: { not: null } },
          orderBy: { position: 'asc' },
          include: { account: true },
        },
      },
      orderBy: { seq: 'desc' },
    })
    return rows
      .filter((post) => post.targets.some((target) => {
        const day = dateInZone(target.scheduledAt!, post.timezone)
        return day >= from && day <= to
      }))
      .map(toCalendarPost)
  }

  /** #35 — per-target reschedule, optionally changing the post's time zone. */
  reschedule(ctx: RequestContext, postId: string, body: RescheduleBody): Promise<CalendarPost> {
    return this.transitions.reschedulePost(ctx, postId, body.changes, body.timezone)
  }

  /** #36 — soft delete while keeping the complete DTO for the undo toast. */
  delete(ctx: RequestContext, postId: string): Promise<CalendarPost> {
    return this.transitions.deletePost(ctx, postId)
  }

  /** #37 — restore a deleted post and re-arm its targets. */
  restore(ctx: RequestContext, postId: string): Promise<CalendarPost> {
    return this.transitions.restorePost(ctx, postId)
  }

  /** #38 — optionally wait 15 seconds for retried targets to settle. */
  async retry(ctx: RequestContext, postId: string, wait: boolean): Promise<CalendarPost> {
    await this.transitions.retryPost(ctx, postId)
    if (!wait) return this.readPost(ctx, postId)
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      const processing = await this.prisma.publishTarget.count({ where: { postId, workspaceId: ctx.workspaceId, status: 'processing' } })
      if (!processing) return this.readPost(ctx, postId)
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    const post = await this.readPost(ctx, postId)
    return post.targets.some((target) => target.status === 'processing') ? { ...post, pending: true } : post
  }

  /** #39 — approve targets awaiting review. */
  approve(ctx: RequestContext, postId: string): Promise<CalendarPost> {
    return this.transitions.approvePost(ctx, postId)
  }

  private async readPost(ctx: Pick<RequestContext, 'workspaceId'>, postId: string): Promise<CalendarPost> {
    const post = await this.transitions.loadPost(ctx, postId)
    return toCalendarPost(post)
  }
}
