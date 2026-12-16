import { Controller, Get } from '@nestjs/common'
import { OverviewDataSchema, OverviewQuerySchema, type OverviewData, type OverviewQuery } from '@smm/shared/overview'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { ZQuery } from '../../common/zod.decorators.js'
import { OverviewService } from './overview.service.js'

/**
 * Overview — DESIGN §5.2 #7 (viewer). The "Needs attention" actions have no endpoint of their own: Retry calls
 * `POST /api/monitoring/jobs/retry` (#44) and Reconnect `POST /api/accounts/reconnect` (#24).
 */
@Controller('overview')
export class OverviewController {
  constructor(private readonly overview: OverviewService) {}

  /** #7 */
  @Get()
  @SandboxLatency(250)
  @ResponseSchema(OverviewDataSchema)
  get(@Ctx() ctx: RequestContext, @ZQuery(OverviewQuerySchema) q: OverviewQuery): Promise<OverviewData> {
    return this.overview.get(ctx, q)
  }
}
