import { Controller, Get, HttpCode, Post } from '@nestjs/common'
import { PlatformParamSchema, type Platform } from '@smm/shared'
import {
  AnalyticsDataSchema,
  AnalyticsMetaSchema,
  AnalyticsQuerySchema,
  BestTimesQuerySchema,
  BestTimesSchema,
  RefreshResultSchema,
  RetrySyncResultSchema,
  type AnalyticsData,
  type AnalyticsMeta,
  type AnalyticsQuery,
  type BestTime,
  type BestTimesQuery,
  type RefreshResult,
  type RetrySyncResult,
} from '@smm/shared/analytics'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { ZParam, ZQuery } from '../../common/zod.decorators.js'
import { AnalyticsService } from './analytics.service.js'

/** Endpoints #9–#13. Reads: viewer; refresh/retry: editor (DESIGN §3.4). */
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  /** #9 */
  @Get('meta')
  @ResponseSchema(AnalyticsMetaSchema)
  meta(@Ctx() ctx: RequestContext): Promise<AnalyticsMeta> {
    return this.analytics.meta(ctx)
  }

  /** #13 */
  @Get('best-times')
  @ResponseSchema(BestTimesSchema)
  bestTimes(@Ctx() ctx: RequestContext, @ZQuery(BestTimesQuerySchema) q: BestTimesQuery): Promise<BestTime[]> {
    return this.analytics.bestTimes(ctx, q.limit)
  }

  /** #10 */
  @Get()
  @SandboxLatency(450)
  @ResponseSchema(AnalyticsDataSchema)
  get(@Ctx() ctx: RequestContext, @ZQuery(AnalyticsQuerySchema) q: AnalyticsQuery): Promise<AnalyticsData> {
    return this.analytics.query(ctx, q)
  }

  /** #11 */
  @Post('refresh')
  @HttpCode(200)
  @Roles('editor')
  @SandboxLatency(1400)
  @ResponseSchema(RefreshResultSchema)
  refresh(@Ctx() ctx: RequestContext): Promise<RefreshResult> {
    return this.analytics.refresh(ctx)
  }

  /** #12 */
  @Post('sync/:platform/retry')
  @HttpCode(200)
  @Roles('editor')
  @SandboxLatency(900)
  @ResponseSchema(RetrySyncResultSchema)
  retry(@Ctx() ctx: RequestContext, @ZParam('platform', PlatformParamSchema) platform: Platform): Promise<RetrySyncResult> {
    return this.analytics.retry(ctx, platform)
  }
}
