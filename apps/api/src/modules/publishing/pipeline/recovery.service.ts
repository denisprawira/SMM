import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common'
import { PeriodicSchedulers } from '../../../infra/queue/periodic-schedulers.service.js'
import { JOB, QUEUE } from '../../../infra/queue/queue-names.js'
import { SweepService } from './sweep.service.js'

export const SWEEP_EVERY_MS = 60_000

/**
 * Worker-role boot (DESIGN §7.7): register the `sweep` job scheduler (through `PeriodicSchedulers`, the only allowed
 * path — REVIEW F12) and run one sweep, which re-arms every interrupted `processing` target (same attempt → the
 * publisher resumes) and every due `scheduled` target without a live job. Semaphores of a crashed worker expire by
 * lease. Other packages register their own schedulers (account-health, insights-sync, oauth-gc, drive-index).
 */
@Injectable()
export class RecoveryService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RecoveryService.name)

  constructor(
    private readonly periodic: PeriodicSchedulers,
    private readonly sweep: SweepService,
  ) {}

  async onApplicationBootstrap() {
    try {
      await this.recover()
    } catch (e) {
      // Never block the API from booting; the next sweep tick retries.
      this.logger.error(`Recovery sweep failed: ${(e as Error).message}`)
    }
  }

  async recover() {
    await this.periodic.upsert(QUEUE.scheduler, JOB.sweep, { every: SWEEP_EVERY_MS }, { name: JOB.sweep, opts: { removeOnComplete: true, removeOnFail: 100 } })
    return this.sweep.run()
  }
}
