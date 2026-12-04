import { Inject, Injectable } from '@nestjs/common'
import type { JobSchedulerTemplateOptions, RepeatOptions } from 'bullmq'
import { ClockService } from '../clock/clock.service.js'
import { JOB, periodicSchedulersEnabled, QUEUES, type QueueName, type Queues } from './queue-names.js'

/** Schedulers that may run with a fixed clock (the sweep only arms what is already due, so it never moves figures). */
const ALWAYS_ON = new Set<string>([JOB.sweep])

/**
 * The only way to register BullMQ job schedulers (REVIEW F12). A scheduler with `every` runs once immediately when it
 * is upserted, so with `CLOCK_MODE=fixed` everything but `sweep` would rewrite seeded figures on every boot
 * ("Synced 2 min ago", the YouTube outage demo). With a fixed clock those schedulers are removed instead of upserted;
 * they run on explicit triggers (endpoints, `POST /api/dev/clock`).
 */
@Injectable()
export class PeriodicSchedulers {
  constructor(
    private readonly clock: ClockService,
    @Inject(QUEUES) private readonly queues: Queues,
  ) {}

  /** True when `schedulerId` may be registered under the current clock mode. */
  allowed(schedulerId: string) {
    return ALWAYS_ON.has(schedulerId) || periodicSchedulersEnabled(this.clock.mode())
  }

  /** Upsert (or, when not allowed, remove) a job scheduler. Returns whether it is registered now. */
  async upsert(
    queue: QueueName,
    schedulerId: string,
    repeat: Omit<RepeatOptions, 'key'>,
    job: { name: string; data?: Record<string, unknown>; opts?: JobSchedulerTemplateOptions },
  ): Promise<boolean> {
    if (!this.allowed(schedulerId)) {
      await this.queues[queue].removeJobScheduler(schedulerId)
      return false
    }
    await this.queues[queue].upsertJobScheduler(schedulerId, repeat, job)
    return true
  }
}
