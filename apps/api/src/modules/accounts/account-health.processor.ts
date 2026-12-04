import { Processor, WorkerHost } from '@nestjs/bullmq'
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common'
import type { Job } from 'bullmq'
import { PeriodicSchedulers } from '../../infra/queue/periodic-schedulers.service.js'
import { JOB, QUEUE } from '../../infra/queue/queue-names.js'
import { SchedulerJobRegistry } from '../publishing/pipeline/sweep.processor.js'
import { AccountConnectionsService } from './account-connections.service.js'
import { AccountHealthService } from './account-health.service.js'

/** Worker of the `oauth` queue: `complete {stateId}` — sandbox OAuth completion (delayed 2400 ms connect / 1500 ms reconnect). */
@Processor(QUEUE.oauth, { concurrency: 4 })
export class OAuthCompletionProcessor extends WorkerHost {
  private readonly logger = new Logger(OAuthCompletionProcessor.name)

  constructor(private readonly connections: AccountConnectionsService) {
    super()
  }

  async process(job: Job): Promise<unknown> {
    if (job.name === JOB.oauthComplete) return this.connections.completeSandbox(String((job.data as { stateId?: unknown }).stateId ?? ''))
    this.logger.warn(`Unknown job ${job.name} on the oauth queue`)
    return null
  }
}

/**
 * Periodic jobs of the accounts package on the shared `scheduler` queue (DESIGN §7.1). That queue has exactly one
 * BullMQ worker (the pipeline's `SchedulerProcessor`, which dispatches by job name), so the handlers are registered
 * with `SchedulerJobRegistry` instead of declaring a second `@Processor('scheduler')`:
 * - `account-health` — hourly trigger at :05; checks the workspaces where it is 06:xx (daily 06:00 workspace time);
 * - `oauth-gc` — hourly: abandoned connect/reconnect flows end as `expired`, states a day past expiry are purged.
 * Both go through `PeriodicSchedulers` (removed under `CLOCK_MODE=fixed`, REVIEW F12). Worker roles only.
 */
@Injectable()
export class AccountSchedulerJobs implements OnModuleInit, OnApplicationBootstrap {
  constructor(
    private readonly connections: AccountConnectionsService,
    private readonly health: AccountHealthService,
    private readonly periodic: PeriodicSchedulers,
    private readonly registry: SchedulerJobRegistry,
  ) {}

  onModuleInit() {
    this.registry.register(JOB.accountHealth, async () => ({ reauth: await this.health.runScheduled() }))
    this.registry.register(JOB.oauthGc, async () => ({ expired: await this.connections.expireStale(undefined, true) }))
  }

  async onApplicationBootstrap() {
    await this.periodic.upsert(QUEUE.scheduler, JOB.accountHealth, { pattern: '5 * * * *' }, { name: JOB.accountHealth, opts: { removeOnComplete: 50, removeOnFail: 100 } })
    await this.periodic.upsert(QUEUE.scheduler, JOB.oauthGc, { every: 3_600_000 }, { name: JOB.oauthGc, opts: { removeOnComplete: 50, removeOnFail: 100 } })
  }
}
