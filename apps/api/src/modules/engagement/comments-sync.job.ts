import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common'
import { PeriodicSchedulers } from '../../infra/queue/periodic-schedulers.service.js'
import { JOB, QUEUE } from '../../infra/queue/queue-names.js'
import { SchedulerJobRegistry } from '../publishing/pipeline/sweep.processor.js'
import { CommentsSyncService } from './comments-sync.service.js'

export const COMMENTS_SYNC_EVERY_MS = 30 * 60_000

/**
 * `comments-sync` every 30 min on the shared `scheduler` queue, dispatched by `SchedulerJobRegistry` like
 * `insights-sync`. With `CLOCK_MODE=fixed` `PeriodicSchedulers` removes it (the sandbox seed stays as it is); the
 * Engagement page's Refresh button is the explicit trigger then. Worker role only.
 */
@Injectable()
export class CommentsSyncJob implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(CommentsSyncJob.name)

  constructor(
    private readonly sync: CommentsSyncService,
    private readonly periodic: PeriodicSchedulers,
    private readonly registry: SchedulerJobRegistry,
  ) {}

  onModuleInit() {
    this.registry.register(JOB.commentsSync, () => this.run())
  }

  async onApplicationBootstrap() {
    await this.periodic.upsert(QUEUE.scheduler, JOB.commentsSync, { every: COMMENTS_SYNC_EVERY_MS }, { name: JOB.commentsSync, opts: { removeOnComplete: 50, removeOnFail: 100 } })
  }

  async run(): Promise<void> {
    const started = Date.now()
    await this.sync.syncAll()
    this.logger.log(`Comments sync finished in ${Date.now() - started} ms`)
  }
}
