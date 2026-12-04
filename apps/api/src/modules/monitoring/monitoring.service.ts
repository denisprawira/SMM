import { Injectable } from '@nestjs/common'
import { PUBLISH_STATUSES, type JobDetail, type JobPost, type JobsPage, type Outcome, type StatusCounts } from '@smm/shared'
import { MONITORING_PAGE_SIZE, monthRangeKey, type MonitoringFilters, type MonitoringQuery } from '@smm/shared/monitoring'
import { notFound } from '../../common/app-errors.js'
import { paginate } from '../../common/pagination.js'
import type { RequestContext } from '../../common/request-context.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { POST_DTO_INCLUDE, toJobPost, type PostWithRelations } from '../publishing/core/target-dto.js'
import { TargetTransitionsService } from '../publishing/core/target-transitions.service.js'
import { monitoringCsv } from './export.js'
import { countsSql, postPageSql, scopeWindow, targetRowsSql, totalsSql, type MonitoringScope } from './monitoring.query.js'

type Scoped = { scope: MonitoringScope; tz: string; today: string }

export const jobNotFound = (id: string) => notFound(`No publishing job with id “${id}”.`)

/** Post Monitoring (DESIGN §5.3): list, detail, failed count, CSV export; target actions go through publishing core. */
@Injectable()
export class MonitoringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly transitions: TargetTransitionsService,
  ) {}

  /** #43 — one page of posts (grouped) or targets (flat), plus per-status counts of the scoped targets. */
  async list(ctx: RequestContext, q: MonitoringQuery): Promise<JobsPage> {
    const { scope, tz } = await this.scoped(ctx, q)
    const grouped = q.grouped ?? true
    const [countRows, totalRows] = await Promise.all([
      this.prisma.$queryRaw<{ status: string; n: number }[]>(countsSql(scope)),
      this.prisma.$queryRaw<{ targets: number; posts: number }[]>(totalsSql(scope, q.status)),
    ])
    const counts = Object.fromEntries([['all', 0], ...PUBLISH_STATUSES.map((s) => [s, 0])]) as StatusCounts
    for (const r of countRows) {
      counts[r.status as keyof StatusCounts] = r.n
      counts.all += r.n
    }
    const totals = totalRows[0] ?? { targets: 0, posts: 0 }
    const size = grouped ? MONITORING_PAGE_SIZE.posts : MONITORING_PAGE_SIZE.targets
    const { page, pageCount, skip, take } = paginate(grouped ? totals.posts : totals.targets, q.page, size)

    let posts: JobPost[] = []
    let rows: JobsPage['rows'] = []
    if (grouped) {
      const ids = (await this.prisma.$queryRaw<{ id: string }[]>(postPageSql(scope, q.status, skip, take))).map((r) => r.id)
      const byId = await this.loadPosts(ctx, ids)
      posts = ids.flatMap((id) => (byId.has(id) ? [toJobPost(byId.get(id)!, tz)] : []))
    } else {
      const pageRows = await this.prisma.$queryRaw<{ id: string; postId: string }[]>(targetRowsSql(scope, q.status, { skip, take }))
      const dto = await this.postDtos(ctx, pageRows.map((r) => r.postId), tz)
      rows = pageRows.flatMap((r) => (dto.has(r.postId) ? [{ post: dto.get(r.postId)!, targetId: r.id }] : []))
    }
    return { grouped, posts, rows, counts, totalPosts: totals.posts, totalTargets: totals.targets, page, pageCount }
  }

  /** #49 — the post of a job, focused on that job. Deleted posts and other workspaces' jobs → 404. */
  async detail(ctx: RequestContext, jobId: string): Promise<JobDetail> {
    const target = await this.prisma.publishTarget.findFirst({
      where: { id: jobId, workspaceId: ctx.workspaceId, post: { deletedAt: null } },
      select: { postId: true },
    })
    if (!target) throw jobNotFound(jobId)
    const post = await this.prisma.post.findFirst({ where: { id: target.postId, workspaceId: ctx.workspaceId, deletedAt: null }, include: POST_DTO_INCLUDE })
    if (!post) throw jobNotFound(jobId)
    return { post: toJobPost(post, await this.timeZone(ctx)), focusId: jobId }
  }

  /** #47 — unresolved failed targets on live posts (sidebar badge; same rule as the session's `failedJobs`). */
  async failedCount(ctx: RequestContext): Promise<{ count: number }> {
    const count = await this.prisma.publishTarget.count({ where: { workspaceId: ctx.workspaceId, status: 'failed', post: { deletedAt: null } } })
    return { count }
  }

  /** #48 — every matching target (all pages) as the mock's CSV. */
  async exportCsv(ctx: RequestContext, f: MonitoringFilters): Promise<{ csv: string; total: number }> {
    const { scope, tz, today } = await this.scoped(ctx, f)
    const matching = await this.prisma.$queryRaw<{ id: string; postId: string }[]>(targetRowsSql(scope, f.status))
    const dto = await this.postDtos(ctx, matching.map((r) => r.postId), tz)
    const rows = matching.flatMap((r) => {
      const post = dto.get(r.postId)
      const target = post?.targets.find((t) => t.id === r.id)
      return post && target ? [{ post, target }] : []
    })
    return { csv: monitoringCsv(rows, tz, today), total: rows.length }
  }

  /* ── #44–#46 bulk target actions (TargetTransitionsService, DESIGN §7.4) ─── */

  retry(ctx: RequestContext, ids: string[]): Promise<Outcome> {
    return this.transitions.retryTargets(ctx, ids)
  }

  cancel(ctx: RequestContext, ids: string[]): Promise<Outcome> {
    return this.transitions.cancelTargets(ctx, ids)
  }

  restore(ctx: RequestContext, ids: string[]): Promise<Outcome> {
    return this.transitions.restoreTargets(ctx, ids)
  }

  /* ── helpers ─────────────────────────────────────────────────────── */

  private async timeZone(ctx: RequestContext) {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: ctx.workspaceId }, select: { timeZone: true } })
    return ws.timeZone
  }

  private async scoped(ctx: RequestContext, f: MonitoringFilters): Promise<Scoped> {
    const tz = await this.timeZone(ctx)
    const today = this.clock.today(tz)
    const range = f.range ?? monthRangeKey(today)
    return {
      scope: { workspaceId: ctx.workspaceId, ...scopeWindow(range, today, tz), q: f.q, platform: f.platform, accountId: f.account },
      tz,
      today,
    }
  }

  private async loadPosts(ctx: RequestContext, ids: string[]): Promise<Map<string, PostWithRelations>> {
    const unique = [...new Set(ids)]
    if (unique.length === 0) return new Map()
    const posts = await this.prisma.post.findMany({ where: { id: { in: unique }, workspaceId: ctx.workspaceId, deletedAt: null }, include: POST_DTO_INCLUDE })
    return new Map(posts.map((p) => [p.id, p]))
  }

  /** Post DTOs by id (each post mapped once, shared by its rows). */
  private async postDtos(ctx: RequestContext, ids: string[], tz: string): Promise<Map<string, JobPost>> {
    const posts = await this.loadPosts(ctx, ids)
    return new Map([...posts].map(([id, p]) => [id, toJobPost(p, tz)]))
  }
}
