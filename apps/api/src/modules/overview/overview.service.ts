import { Injectable } from '@nestjs/common'
import { addDaysIso, type Platform } from '@smm/shared'
import { OVERVIEW_RANGE_DAYS, type OverviewData, type OverviewQuery } from '@smm/shared/overview'
import type { RequestContext } from '../../common/request-context.js'
import { Prisma } from '../../generated/prisma/client.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { AnalyticsEngine, computeAnalytics } from '../analytics/analytics.engine.js'
import { buildOverview, type ListPostRow } from './overview.projection.js'

/** Rows of "Upcoming scheduled" and "Recently published". */
export const OVERVIEW_LIST_LIMIT = 4
/** Failed rows listed under "Needs attention" (the count covers all of them; "View all" opens Monitoring). */
export const OVERVIEW_FAILED_LIMIT = 50
const RECENT_WINDOW_MS = 24 * 3_600_000

/**
 * `timestamp(3)` columns hold UTC wall time; an ISO string cast to `timestamp` keeps that wall time, so comparisons
 * are exact whatever the session time zone (same rule as monitoring.query.ts).
 */
const ts = (d: Date) => Prisma.sql`${d.toISOString()}::timestamp`

type PostWithTargets = Omit<ListPostRow, 'targets'> & { targets: { platform: Platform; status: string; scheduledAt: Date | null; publishedAt: Date | null }[] }

/** `GET /api/overview` (#7, DESIGN §5.3 "Overview"): a projection of analytics + publishing state, no own table. */
@Injectable()
export class OverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly engine: AnalyticsEngine,
  ) {}

  async get(ctx: RequestContext, q: OverviewQuery): Promise<OverviewData> {
    const ws = ctx.workspaceId
    const now = this.clock.now()
    const live = { workspaceId: ws, post: { deletedAt: null } }

    // KPIs / split / trend: the last N days ending at analytics `dataEnd`, scoped by the account group. Same engine
    // and filters as `GET /api/analytics` → the two screens always agree. Unknown group → 400 "Unknown account filter.".
    const input = await this.engine.load(ws)
    const analytics = computeAnalytics(input, { from: addDaysIso(input.dataEnd, -(OVERVIEW_RANGE_DAYS[q.range] - 1)), to: input.dataEnd, platform: 'all', account: q.account })

    // Lists and counts stay workspace-wide whatever the account filter (DESIGN §5.3).
    const [workspace, scheduledCount, failedCount, failed, reauth, upcomingIds, recentIds] = await Promise.all([
      this.prisma.workspace.findUniqueOrThrow({ where: { id: ws }, select: { timeZone: true } }),
      this.prisma.publishTarget.count({ where: { ...live, status: 'scheduled' } }),
      this.prisma.publishTarget.count({ where: { ...live, status: 'failed' } }),
      this.prisma.publishTarget.findMany({
        where: { ...live, status: 'failed' },
        orderBy: [{ scheduledAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
        take: OVERVIEW_FAILED_LIMIT,
        select: { id: true, platform: true, error: true, post: { select: { title: true } }, account: { select: { platform: true, name: true, handle: true } } },
      }),
      this.prisma.socialAccount.findMany({
        where: { workspaceId: ws, deletedAt: null, status: 'reauth' },
        orderBy: { position: 'asc' },
        select: { id: true, platform: true, name: true, handle: true, tokenExpiresAt: true },
      }),
      this.upcomingPostIds(ws, now),
      this.recentPostIds(ws, now),
    ])

    const posts = await this.loadPosts(ws, [...upcomingIds, ...recentIds])
    const views = await this.viewsByPost(ws, recentIds)
    const since = now.getTime() - RECENT_WINDOW_MS

    return buildOverview({
      now,
      timeZone: workspace.timeZone,
      analytics,
      scheduledCount,
      failedCount,
      failed: failed.map((t) => ({ ...t, platform: t.platform as Platform, account: { ...t.account, platform: t.account.platform as Platform } })),
      reauth: reauth.map((a) => ({ ...a, platform: a.platform as Platform })),
      upcoming: upcomingIds.flatMap((id) => {
        const post = posts.get(id)
        const at = post ? earliest(post.targets.filter((t) => t.status === 'scheduled' && t.scheduledAt && t.scheduledAt > now).map((t) => t.scheduledAt!)) : null
        return post && at ? [{ post, at }] : []
      }),
      recent: recentIds.flatMap((id) => {
        const post = posts.get(id)
        const at = post ? latest(post.targets.filter((t) => t.status === 'published' && t.publishedAt && t.publishedAt.getTime() > since && t.publishedAt <= now).map((t) => t.publishedAt!)) : null
        return post && at ? [{ post, at, views: views.get(id) ?? 0 }] : []
      }),
    })
  }

  /**
   * Upcoming posts (DESIGN §5.3): a scheduled target still ahead, and nothing already going out — none processing,
   * published or failed. Ordered by their earliest scheduled target; the first one is "Next".
   */
  private async upcomingPostIds(workspaceId: string, now: Date): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p.id
      FROM posts p
      JOIN publish_targets t ON t."postId" = p.id
      WHERE p."workspaceId" = ${workspaceId}
        AND p."deletedAt" IS NULL
        AND t.status = 'scheduled'
        AND t."scheduledAt" > ${ts(now)}
        AND NOT EXISTS (
          SELECT 1 FROM publish_targets x WHERE x."postId" = p.id AND x.status IN ('processing', 'published', 'failed')
        )
      GROUP BY p.id, p.seq
      ORDER BY MIN(t."scheduledAt") ASC, p.seq ASC
      LIMIT ${OVERVIEW_LIST_LIMIT}`)
    return rows.map((r) => r.id)
  }

  /** Posts with a target published in `(now − 24 h, now]`, latest publish first. */
  private async recentPostIds(workspaceId: string, now: Date): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p.id
      FROM posts p
      JOIN publish_targets t ON t."postId" = p.id
      WHERE p."workspaceId" = ${workspaceId}
        AND p."deletedAt" IS NULL
        AND t.status = 'published'
        AND t."publishedAt" > ${ts(new Date(now.getTime() - RECENT_WINDOW_MS))}
        AND t."publishedAt" <= ${ts(now)}
      GROUP BY p.id, p.seq
      ORDER BY MAX(t."publishedAt") DESC, p.seq DESC
      LIMIT ${OVERVIEW_LIST_LIMIT}`)
    return rows.map((r) => r.id)
  }

  private async loadPosts(workspaceId: string, ids: string[]): Promise<Map<string, PostWithTargets>> {
    if (ids.length === 0) return new Map()
    const rows = await this.prisma.post.findMany({
      where: { workspaceId, id: { in: ids }, deletedAt: null },
      select: { id: true, title: true, tone: true, targets: { orderBy: { position: 'asc' }, select: { platform: true, status: true, scheduledAt: true, publishedAt: true } } },
    })
    return new Map(rows.map((p) => [p.id, { ...p, targets: p.targets.map((t) => ({ ...t, platform: t.platform as Platform })) }]))
  }

  /** Σ of the content insights linked to each post (0 when none). */
  private async viewsByPost(workspaceId: string, postIds: string[]): Promise<Map<string, number>> {
    if (postIds.length === 0) return new Map()
    const sums = await this.prisma.contentInsight.groupBy({ by: ['postId'], where: { workspaceId, postId: { in: postIds }, removedAt: null }, _sum: { views: true } })
    return new Map(sums.flatMap((s) => (s.postId ? [[s.postId, s._sum.views ?? 0] as const] : [])))
  }
}

const earliest = (dates: Date[]) => dates.reduce<Date | null>((min, d) => (!min || d < min ? d : min), null)
const latest = (dates: Date[]) => dates.reduce<Date | null>((max, d) => (!max || d > max ? d : max), null)
