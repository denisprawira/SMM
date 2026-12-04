import { Processor, WorkerHost } from '@nestjs/bullmq'
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common'
import { DelayedError, type Job } from 'bullmq'
import { JOB, QUEUE } from '../../../infra/queue/queue-names.js'
import { SweepService } from './sweep.service.js'

export type SchedulerJobHandler = (job: Job) => Promise<unknown>

/**
 * Handlers for the other jobs of the shared `scheduler` queue (account-health, insights-sync, oauth-gc, DESIGN §7.1).
 * A BullMQ queue hands any job to any of its workers, so the queue has exactly one processor (below) that dispatches
 * by job name. Other packages register here instead of declaring another `@Processor('scheduler')`:
 * `constructor(registry: SchedulerJobRegistry) { registry.register(JOB.accountHealth, (job) => this.run(job)) }`.
 */
@Injectable()
export class SchedulerJobRegistry {
  private readonly handlers = new Map<string, SchedulerJobHandler>()

  register(name: string, handler: SchedulerJobHandler) {
    if (name === JOB.sweep) throw new Error('The sweep is handled by the publishing pipeline')
    this.handlers.set(name, handler)
  }

  get(name: string) {
    return this.handlers.get(name)
  }
}

/** A job nobody here handles is handed back (delayed) this many times before being dropped. */
const MAX_HANDOFFS = 20
const HANDOFF_DELAY_MS = 2000

/** Worker of the `scheduler` queue (concurrency 1): `sweep` + registered handlers. */
@Processor(QUEUE.scheduler, { concurrency: 1 })
export class SchedulerProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(SchedulerProcessor.name)

  constructor(
    private readonly sweep: SweepService,
    private readonly registry: SchedulerJobRegistry,
  ) {
    super()
  }

  onApplicationBootstrap() {
    this.worker.on('error', (e) => this.logger.warn(`Worker error: ${e.message}`))
  }

  async process(job: Job, token?: string): Promise<unknown> {
    if (job.name === JOB.sweep) return this.sweep.run()
    const handler = this.registry.get(job.name)
    if (handler) return handler(job)
    // Not registered in this process (e.g. another package still declares its own scheduler processor): hand it
    // back so that worker can pick it up, instead of completing or failing it here.
    const handoffs = Number((job.data as { __handoffs?: number } | undefined)?.__handoffs ?? 0)
    if (handoffs >= MAX_HANDOFFS) {
      this.logger.warn(`No handler for scheduler job “${job.name}”; dropped after ${handoffs} hand-offs`)
      return { skipped: true }
    }
    await job.updateData({ ...(job.data as object), __handoffs: handoffs + 1 })
    await job.moveToDelayed(Date.now() + HANDOFF_DELAY_MS, token)
    throw new DelayedError()
  }
}
