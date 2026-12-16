import { Processor, WorkerHost } from '@nestjs/bullmq'
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common'
import type { Job } from 'bullmq'
import { PeriodicSchedulers } from '../../infra/queue/periodic-schedulers.service.js'
import { JOB, QUEUE } from '../../infra/queue/queue-names.js'
import { DriveIndexService, type DriveIndexJob } from './drive-index.service.js'

export const DRIVE_INDEX_SCHEDULER_ID = 'drive-index'
const EVERY_MS = 15 * 60_000

/** Runs Drive index jobs: after a connect, after a content-folder change, and the 15-minute incremental sync. */
@Processor(QUEUE.driveIndex)
export class DriveIndexProcessor extends WorkerHost {
  private readonly logger = new Logger(DriveIndexProcessor.name)

  constructor(private readonly index: DriveIndexService) {
    super()
  }

  async process(job: Job<DriveIndexJob>): Promise<{ changes: number }> {
    const changes = await this.index.run(job.data)
    if (changes > 0) this.logger.log(`Drive index (${job.data.kind}) applied ${changes} changes`)
    return { changes }
  }
}

/**
 * Registers the periodic incremental sync through `PeriodicSchedulers` (REVIEW F12): with `CLOCK_MODE=fixed` it is
 * removed instead, so "Synced 2 min ago" and the seeded index never move on their own.
 */
@Injectable()
export class DriveIndexSchedule implements OnApplicationBootstrap {
  constructor(private readonly periodic: PeriodicSchedulers) {}

  async onApplicationBootstrap() {
    const job: DriveIndexJob = { kind: 'all' }
    await this.periodic.upsert(QUEUE.driveIndex, DRIVE_INDEX_SCHEDULER_ID, { every: EVERY_MS }, { name: JOB.driveIndex, data: job, opts: { removeOnComplete: true, removeOnFail: 100 } })
  }
}
