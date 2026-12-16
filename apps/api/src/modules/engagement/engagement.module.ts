import { Module } from '@nestjs/common'
import { workerProviders } from '../../infra/queue/queue.module.js'
import { AnalyticsModule } from '../analytics/analytics.module.js'
import { CommentsSyncJob } from './comments-sync.job.js'
import { CommentsSyncService } from './comments-sync.service.js'
import { EngagementController } from './engagement.controller.js'
import { EngagementService } from './engagement.service.js'

/** Engagement page: platform posts with views and comments per account, comment threads, replies, comments sync. */
@Module({
  imports: [AnalyticsModule],
  controllers: [EngagementController],
  providers: [EngagementService, CommentsSyncService, ...workerProviders(CommentsSyncJob)],
})
export class EngagementModule {}
