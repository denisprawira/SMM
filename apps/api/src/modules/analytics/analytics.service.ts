import { Injectable } from '@nestjs/common'
import { addDaysIso, minutesLabel, PLATFORM_LABEL, zonedInstant, type Platform } from '@smm/shared'
import { ANALYTICS_PLATFORMS, analyticsDataStart, type AnalyticsData, type AnalyticsMeta, type AnalyticsQuery, type BestTime, type RefreshResult, type RetrySyncResult } from '@smm/shared/analytics'
import { AppError, badRequest } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { AnalyticsEngine, computeAnalytics } from './analytics.engine.js'
import { InsightsSyncService } from './insights-sync.service.js'

const WEEK_MS = 7 * 86_400_000

/** "Thu" for a calendar date. */
const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })

/**
 * Stored best-time slots that are still ahead of `now`, in time order. A slot already in the past rolls forward by
 * whole weeks (same weekday and time), so a live or system clock never offers a time in the past (REVIEW W4-4).
 */
export function upcomingBestTimes(slots: { date: string; minutes: number; label: string }[], now: Date, tz: string, limit: number): BestTime[] {
  return slots
    .map((s) => {
      let date = s.date
      let at = zonedInstant(date, s.minutes, tz)
      if (at.getTime() > now.getTime()) return { ...s, at }
      date = addDaysIso(date, 7 * Math.max(1, Math.ceil((now.getTime() - at.getTime()) / WEEK_MS)))
      at = zonedInstant(date, s.minutes, tz)
      while (at.getTime() <= now.getTime()) {
        date = addDaysIso(date, 7)
        at = zonedInstant(date, s.minutes, tz)
      }
      return { date, minutes: s.minutes, label: `${weekdayOf(date)} ${minutesLabel(s.minutes)}`, at }
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, limit)
    .map(({ date, minutes, label }) => ({ date, minutes, label }))
}

/** Endpoints #9–#13 (DESIGN §5.2/§5.3 "Analytics"). */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly engine: AnalyticsEngine,
    private readonly sync: InsightsSyncService,
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  /** #9 */
  meta(ctx: RequestContext): Promise<AnalyticsMeta> {
    return this.engine.meta(ctx.workspaceId)
  }

  /** #10 — days must lie in `[dataStart, dataEnd]`; omitted days = the last 30. */
  async query(ctx: RequestContext, q: AnalyticsQuery): Promise<AnalyticsData> {
    const input = await this.engine.load(ctx.workspaceId)
    const dataEnd = input.dataEnd
    const dataStart = analyticsDataStart(dataEnd)
    const from = q.from ?? addDaysIso(dataEnd, -29)
    const to = q.to ?? dataEnd
    if (from < dataStart || to > dataEnd) throw badRequest(`Pick dates between ${dataStart} and ${dataEnd}.`, { dataStart, dataEnd })
    return computeAnalytics(input, { from, to, platform: q.platform, account: q.account }).data
  }

  /** #11 — 200 `{ failed }` unless every platform failed (503). */
  async refresh(ctx: RequestContext): Promise<RefreshResult> {
    const { failed } = await this.sync.refreshAll(ctx.workspaceId)
    if (failed.length === ANALYTICS_PLATFORMS.length) throw AppError.of('PROVIDER_UNAVAILABLE', 'Couldn’t reach any platform. Please try again.', { failed })
    return { failed }
  }

  /** #12 — one platform; failure → 503 with the platform's status code. */
  async retry(ctx: RequestContext, platform: Platform): Promise<RetrySyncResult> {
    const outcome = await this.sync.syncPlatform(ctx.workspaceId, platform)
    if (!outcome.ok) throw AppError.of('PROVIDER_UNAVAILABLE', `Couldn’t reach ${PLATFORM_LABEL[platform]}. Please try again.`, { platform, providerStatus: outcome.code })
    return { platform }
  }

  /** #13 */
  async bestTimes(ctx: RequestContext, limit: number): Promise<BestTime[]> {
    const [ws, slots] = await Promise.all([
      this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { timeZone: true } }),
      this.prisma.bestTimeSlot.findMany({ where: { workspaceId: ctx.workspaceId }, orderBy: { position: 'asc' } }),
    ])
    return upcomingBestTimes(
      slots.map((s) => ({ date: s.date.toISOString().slice(0, 10), minutes: s.minutes, label: s.label })),
      this.clock.now(),
      ws?.timeZone ?? 'UTC',
      limit,
    )
  }
}
