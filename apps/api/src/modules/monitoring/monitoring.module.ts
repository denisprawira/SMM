import { Module } from '@nestjs/common'
import { MonitoringController } from './monitoring.controller.js'
import { MonitoringService } from './monitoring.service.js'

/** Post Monitoring (DESIGN §5.2 #43–#49). Target transitions come from the global PublishingCoreModule. */
@Module({
  controllers: [MonitoringController],
  providers: [MonitoringService],
  exports: [MonitoringService],
})
export class MonitoringModule {}
