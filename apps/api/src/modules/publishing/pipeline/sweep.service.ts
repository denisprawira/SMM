import { randomUUID } from 'node:crypto'
import { Inject, Injectable, Logger } from '@nestjs/common'
import type { Platform } from '@smm/shared'
import type { Redis } from 'ioredis'
import { ClockService } from '../../../infra/clock/clock.service.js'
import { PrismaService } from '../../../infra/prisma/prisma.service.js'
import { QUEUES, type Queues } from '../../../infra/queue/queue.module.js'
import { publishQueueName } from '../../../infra/queue/queue-names.js'
import { REDIS } from '../../../infra/queue/redis.provider.js'
import { ARM_HORIZON_MS, PublishScheduler } from '../core/publish-scheduler.service.js'

/** BullMQ states in which an armed job will still run (REVIEW W5-6: includes prioritized and waiting-children). */
const ALIVE = new Set<string>(['active', 'waiting', 'delayed', 'prioritized', 'waiting-children', 'paused'])
const BATCH = 5000
/** One sweep at a time across processes (boot recovery + the periodic job + other workers would double-arm). */
const LOCK_KEY = 'lock:sweep'
const LOCK_MS = 60_000
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`

const SELECT = { id: true, platform: true, status: true, scheduledAt: true, attempt: true, scheduleVersion: true, pausedReason: true, queueJobId: true } as const

/**
 * The sweep (DESIGN §7.3, every 60 s and on boot) keeps Redis in step with the DB:
 * - `scheduled`, unpaused targets of live posts due within 24 h whose job is missing or finished → armed
 *   (`PublishScheduler.arm` leaves future targets alone under a fixed clock);
 * - `processing` targets whose job is missing, failed or finished (crash, shutdown, exhausted retries past the commit
 *   point) → re-armed for the same attempt, which resumes. Seeded processing targets have no job (`queueJobId`
 *   null): they are a frozen snapshot under a fixed clock and are treated as interrupted otherwise.
 */
@Injectable()
export class SweepService {
  private readonly logger = new Logger(SweepService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly scheduler: PublishScheduler,
    @Inject(QUEUES) private readonly queues: Queues,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Runs a sweep unless another process is sweeping right now (then `skipped`). */
  async run(): Promise<{ armed: number; recovered: number; skipped?: true }> {
    const token = randomUUID()
    if (!(await this.redis.set(LOCK_KEY, token, 'PX', LOCK_MS, 'NX'))) return { armed: 0, recovered: 0, skipped: true }
    try {
      return await this.sweep()
    } finally {
      await this.redis.eval(RELEASE, 1, LOCK_KEY, token).catch(() => undefined)
    }
  }

  private async sweep(): Promise<{ armed: number; recovered: number }> {
    const horizon = new Date(this.clock.nowMs() + ARM_HORIZON_MS)
    let armed = 0
    let recovered = 0

    const scheduled = await this.prisma.publishTarget.findMany({
      where: { status: 'scheduled', pausedReason: null, scheduledAt: { lte: horizon }, post: { deletedAt: null } },
      select: SELECT,
      orderBy: { scheduledAt: 'asc' },
      take: BATCH,
    })
    for (const t of scheduled) {
      if (await this.alive(t)) continue
      if (await this.scheduler.arm(t)) armed++
    }

    const frozen = this.clock.mode() === 'fixed'
    const processing = await this.prisma.publishTarget.findMany({ where: { status: 'processing', post: { deletedAt: null } }, select: SELECT, take: BATCH })
    for (const t of processing) {
      if (!t.queueJobId ? frozen : await this.alive(t)) continue
      if (await this.scheduler.arm(t)) recovered++
    }
    if (armed || recovered) this.logger.log(`Sweep armed ${armed} due target(s), re-armed ${recovered} interrupted one(s)`)
    return { armed, recovered }
  }

  /** True when the target's armed job exists and will still run. */
  async alive(t: { platform: Platform | string; queueJobId: string | null }): Promise<boolean> {
    if (!t.queueJobId) return false
    const job = await this.queues[publishQueueName(t.platform as Platform)].getJob(t.queueJobId)
    if (!job) return false
    return ALIVE.has(await job.getState())
  }
}
