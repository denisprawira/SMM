import { Module } from '@nestjs/common'
import { workerProviders } from '../../infra/queue/queue.module.js'
import { AnalyticsController } from './analytics.controller.js'
import { AnalyticsEngine } from './analytics.engine.js'
import { AnalyticsService } from './analytics.service.js'
import { InsightsSyncJob } from './insights-sync.processor.js'
import { InsightsSyncService } from './insights-sync.service.js'

/**
 * Analytics (W4): endpoints #9–#13, the insights sync and its 6-hourly `scheduler`-queue job. Exports
 * `AnalyticsEngine` so Overview computes its KPIs with the same function as `GET /api/analytics` (DESIGN §5.3):
 * `engine.compute(workspaceId, { from, to, platform: 'all', account })` → `{ data, engagement, platformViewsDelta }`.
 */
@Module({
  controllers: [AnalyticsController],
  providers: [AnalyticsEngine, AnalyticsService, InsightsSyncService, ...workerProviders(InsightsSyncJob)],
  exports: [AnalyticsEngine, InsightsSyncService],
})
export class AnalyticsModule {}
