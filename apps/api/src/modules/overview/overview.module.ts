import { Module } from '@nestjs/common'
import { AnalyticsModule } from '../analytics/analytics.module.js'
import { OverviewController } from './overview.controller.js'
import { OverviewService } from './overview.service.js'

/**
 * Overview (W8): endpoint #7, a projection with no table of its own. KPIs come from `AnalyticsEngine` (exported by
 * AnalyticsModule) so they always match `GET /api/analytics`; lists and counts come from publishing state.
 */
@Module({
  imports: [AnalyticsModule],
  controllers: [OverviewController],
  providers: [OverviewService],
})
export class OverviewModule {}
