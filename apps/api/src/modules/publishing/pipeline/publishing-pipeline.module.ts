import { Global, Module } from '@nestjs/common'
import { workerProviders } from '../../../infra/queue/queue.module.js'
import { AccountLocks } from './account-locks.js'
import { PUBLISH_PROCESSORS } from './publish.processor.js'
import { PublishRunner } from './publish-runner.service.js'
import { RecoveryService } from './recovery.service.js'
import { SchedulerJobRegistry, SchedulerProcessor } from './sweep.processor.js'
import { SweepService } from './sweep.service.js'

/**
 * Publishing pipeline (DESIGN §7): publish workers per platform, the sweep, boot recovery, per-account semaphores.
 * Everything that consumes queues runs only when `APP_ROLE` is `all` or `worker`; `SchedulerJobRegistry` is always
 * provided (global) so other packages can register their `scheduler`-queue handlers in any role.
 */
@Global()
@Module({
  providers: [SchedulerJobRegistry, ...workerProviders(AccountLocks, PublishRunner, SweepService, RecoveryService, SchedulerProcessor, ...PUBLISH_PROCESSORS)],
  exports: [SchedulerJobRegistry],
})
export class PublishingPipelineModule {}
