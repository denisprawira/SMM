import { Global, Module } from '@nestjs/common'
import { OccupancyController } from './occupancy.controller.js'
import { OccupancyService } from './occupancy.service.js'
import { PublishScheduler } from './publish-scheduler.service.js'
import { TargetTransitionsService } from './target-transitions.service.js'

/** Shared publishing state machine + scheduler (global: Calendar, Monitoring, Overview, Drive, Accounts use it). */
@Global()
@Module({
  controllers: [OccupancyController],
  providers: [PublishScheduler, TargetTransitionsService, OccupancyService],
  exports: [PublishScheduler, TargetTransitionsService, OccupancyService],
})
export class PublishingCoreModule {}
