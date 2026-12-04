import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common'
import { PeriodicSchedulers } from '../../infra/queue/periodic-schedulers.service.js'
import { JOB, QUEUE } from '../../infra/queue/queue-names.js'
import { SchedulerJobRegistry } from '../publishing/pipeline/sweep.processor.js'
import { InsightsSyncService } from './insights-sync.service.js'

export const INSIGHTS_SYNC_EVERY_MS = 6 * 60 * 60_000

/**
 * `insights-sync` every 6 h on the shared `scheduler` queue (DESIGN §7.1, §7.8). That queue has exactly one BullMQ
 * worker (the publishing pipeline's `SchedulerProcessor`), which dispatches by job name, so this registers a handler
 * with `SchedulerJobRegistry` instead of declaring a second `@Processor('scheduler')`.
 *
 * The scheduler goes through `PeriodicSchedulers.upsert()` (DESIGN §0 note 11, REVIEW F12): with `CLOCK_MODE=fixed` it
 * is removed rather than registered, because a run would rewrite the seeded sync states and consume the YouTube
 * outage demo; the refresh endpoints (#11/#12) are the explicit triggers then. Worker role only (`workerProviders`).
 */
@Injectable()
export class InsightsSyncJob implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(InsightsSyncJob.name)

  constructor(
    private readonly sync: InsightsSyncService,
    private readonly periodic: PeriodicSchedulers,
    private readonly registry: SchedulerJobRegistry,
  ) {}

  onModuleInit() {
    this.registry.register(JOB.insightsSync, () => this.run())
  }

  async onApplicationBootstrap() {
    await this.periodic.upsert(QUEUE.scheduler, JOB.insightsSync, { every: INSIGHTS_SYNC_EVERY_MS }, { name: JOB.insightsSync, opts: { removeOnComplete: 50, removeOnFail: 100 } })
  }

  async run(): Promise<void> {
    const started = Date.now()
    await this.sync.syncAll()
    this.logger.log(`Insights sync finished in ${Date.now() - started} ms`)
  }
}
