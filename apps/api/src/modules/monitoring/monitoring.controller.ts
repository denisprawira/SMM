import { Controller, Get, HttpCode, Post, Res } from '@nestjs/common'
import { JobDetailSchema, JobsPageSchema, OutcomeSchema, type JobDetail, type JobsPage, type Outcome } from '@smm/shared'
import {
  FailedCountSchema,
  IdsBodySchema,
  MONITORING_CSV_FILENAME,
  MonitoringExportQuerySchema,
  MonitoringQuerySchema,
  type FailedCount,
  type IdsBody,
  type MonitoringFilters,
  type MonitoringQuery,
} from '@smm/shared/monitoring'
import type { Response } from 'express'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { IdParam, ZBody, ZQuery } from '../../common/zod.decorators.js'
import { MonitoringService } from './monitoring.service.js'

/**
 * Post Monitoring — DESIGN §5.2 #43–#49. Static paths (`failed-count`, `export`, the actions) are declared before
 * `:jobId` so they are matched first. Latencies replay the web mock under `SANDBOX_LATENCY=mock`.
 */
@Controller('monitoring/jobs')
export class MonitoringController {
  constructor(private readonly monitoring: MonitoringService) {}

  /** #43 */
  @Get()
  @SandboxLatency(250)
  @ResponseSchema(JobsPageSchema)
  list(@Ctx() ctx: RequestContext, @ZQuery(MonitoringQuerySchema) q: MonitoringQuery): Promise<JobsPage> {
    return this.monitoring.list(ctx, q)
  }

  /** #47 */
  @Get('failed-count')
  @SandboxLatency(150)
  @ResponseSchema(FailedCountSchema)
  failedCount(@Ctx() ctx: RequestContext): Promise<FailedCount> {
    return this.monitoring.failedCount(ctx)
  }

  /** #48 — `text/csv` attachment + `X-Total-Count`. */
  @Get('export')
  @SandboxLatency(400)
  async export(@Ctx() ctx: RequestContext, @ZQuery(MonitoringExportQuerySchema) f: MonitoringFilters, @Res({ passthrough: true }) res: Response): Promise<string> {
    const { csv, total } = await this.monitoring.exportCsv(ctx, f)
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename=${MONITORING_CSV_FILENAME}`)
    res.setHeader('X-Total-Count', String(total))
    res.setHeader('Cache-Control', 'no-store')
    return csv
  }

  /** #44 */
  @Post('retry')
  @HttpCode(200)
  @Roles('editor')
  @SandboxLatency(500)
  @ResponseSchema(OutcomeSchema)
  retry(@Ctx() ctx: RequestContext, @ZBody(IdsBodySchema) body: IdsBody): Promise<Outcome> {
    return this.monitoring.retry(ctx, body.ids)
  }

  /** #45 */
  @Post('cancel')
  @HttpCode(200)
  @Roles('editor')
  @SandboxLatency(500)
  @ResponseSchema(OutcomeSchema)
  cancel(@Ctx() ctx: RequestContext, @ZBody(IdsBodySchema) body: IdsBody): Promise<Outcome> {
    return this.monitoring.cancel(ctx, body.ids)
  }

  /** #46 (Undo) — returns an Outcome too; the web ignores it. */
  @Post('restore')
  @HttpCode(200)
  @Roles('editor')
  @SandboxLatency(300)
  @ResponseSchema(OutcomeSchema)
  restore(@Ctx() ctx: RequestContext, @ZBody(IdsBodySchema) body: IdsBody): Promise<Outcome> {
    return this.monitoring.restore(ctx, body.ids)
  }

  /** #49 */
  @Get(':jobId')
  @SandboxLatency(250)
  @ResponseSchema(JobDetailSchema)
  detail(@Ctx() ctx: RequestContext, @IdParam('jobId') jobId: string): Promise<JobDetail> {
    return this.monitoring.detail(ctx, jobId)
  }
}
