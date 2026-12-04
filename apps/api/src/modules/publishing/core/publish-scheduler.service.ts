import { Inject, Injectable, Logger } from '@nestjs/common'
import type { Platform } from '@smm/shared'
import type { Redis } from 'ioredis'
import { ClockService } from '../../../infra/clock/clock.service.js'
import { PrismaService } from '../../../infra/prisma/prisma.service.js'
import { QUEUES, type Queues } from '../../../infra/queue/queue.module.js'
import { JOB, publishJobId, publishQueueName, QUEUE, REDIS_KEY, type PublishJobData } from '../../../infra/queue/queue-names.js'
import { REDIS } from '../../../infra/queue/redis.provider.js'

/** Target fields the scheduler needs. */
export type ArmableTarget = {
  id: string
  platform: Platform | string
  status: string
  scheduledAt: Date | null
  attempt: number
  scheduleVersion: number
  pausedReason: string | null
  /** Currently armed job (removed before re-arming). */
  queueJobId?: string | null
}

/** Delayed jobs are only created this far ahead; the sweep arms the rest later (DESIGN §7.3). */
export const ARM_HORIZON_MS = 24 * 60 * 60_000

export const PUBLISH_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 86_400, count: 5000 },
  removeOnFail: { age: 7 * 86_400 },
} as const

/**
 * Keeps Redis in step with the DB (the source of truth). Every `arm()` bumps `publish_targets.armSeq` and enqueues
 * `t-<id>-a<attempt>-v<version>-r<armSeq>` (stored in `queueJobId`); the worker claim matches `armSeq`, so any older
 * job of the same target is stale and no-ops.
 */
@Injectable()
export class PublishScheduler {
  private readonly logger = new Logger(PublishScheduler.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    @Inject(QUEUES) private readonly queues: Queues,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Delay before a target should run, or null when it must not be armed now. */
  armDelay(t: ArmableTarget): number | null {
    if (t.pausedReason) return null
    if (t.status === 'processing') return 0
    if (t.status !== 'scheduled' || !t.scheduledAt) return null
    const delay = t.scheduledAt.getTime() - this.clock.nowMs()
    // A fixed clock never advances: future targets are armed when the dev clock moves (rearmDue / sweep).
    if (delay > 0 && this.clock.mode() === 'fixed') return null
    if (delay > ARM_HORIZON_MS) return null
    return Math.max(0, delay)
  }

  /** Enqueue the target's publish job if it is due within the horizon. Returns the job id (or null). */
  async arm(t: ArmableTarget): Promise<string | null> {
    const delay = this.armDelay(t)
    if (delay === null) return null
    if (t.queueJobId) await this.removeJob(t.platform, t.queueJobId)
    const { armSeq } = await this.prisma.publishTarget.update({ where: { id: t.id }, data: { armSeq: { increment: 1 } }, select: { armSeq: true } })
    const jobId = publishJobId({ ...t, armSeq })
    const data: PublishJobData = { targetId: t.id, attempt: t.attempt, scheduleVersion: t.scheduleVersion, armSeq }
    await this.queues[publishQueueName(t.platform as Platform)].add(JOB.publish, data, { ...PUBLISH_JOB_OPTIONS, jobId, delay })
    await this.prisma.publishTarget.updateMany({ where: { id: t.id, armSeq }, data: { queueJobId: jobId } })
    return jobId
  }

  async armMany(targets: ArmableTarget[]) {
    for (const t of targets) await this.arm(t)
  }

  /** Remove the target's armed job (best effort: an active job is stopped through the cancel flag instead). */
  async disarm(t: { id: string; platform: Platform | string; queueJobId: string | null }) {
    if (!t.queueJobId) return
    await this.removeJob(t.platform, t.queueJobId)
    await this.prisma.publishTarget.updateMany({ where: { id: t.id, queueJobId: t.queueJobId }, data: { queueJobId: null } })
  }

  /** Ask an in-flight worker running `attempt` to stop (`onProgress` / pre-publish checks throw `CancelledError`). */
  async signalCancel(targetId: string, attempt: number) {
    await this.redis.set(REDIS_KEY.cancel(targetId, attempt), '1', 'EX', 3600)
  }

  async isCancelRequested(targetId: string, attempt: number) {
    return (await this.redis.exists(REDIS_KEY.cancel(targetId, attempt))) === 1
  }

  /**
   * After the (sandbox) clock moved: arm every scheduled, unpaused target of a live post that is now due, even if a
   * delayed job exists (its real-time delay no longer matches the clock). Returns how many were armed.
   */
  async rearmDue(): Promise<number> {
    const due = await this.prisma.publishTarget.findMany({
      where: { status: 'scheduled', pausedReason: null, scheduledAt: { lte: this.clock.now() }, post: { deletedAt: null } },
      select: { id: true, platform: true, status: true, scheduledAt: true, attempt: true, scheduleVersion: true, pausedReason: true, queueJobId: true },
    })
    await this.armMany(due)
    return due.length
  }

  /** Ask the worker to run a sweep now (after the dev clock moved, after reseed). */
  async requestSweep() {
    await this.queues[QUEUE.scheduler].add(JOB.sweep, {}, { removeOnComplete: true, removeOnFail: 100 })
  }

  private async removeJob(platform: Platform | string, jobId: string) {
    try {
      const job = await this.queues[publishQueueName(platform as Platform)].getJob(jobId)
      if (job && !(await job.isActive())) await job.remove()
    } catch (e) {
      this.logger.debug(`Could not remove job ${jobId}: ${(e as Error).message}`)
    }
  }
}
