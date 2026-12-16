import type { Platform } from '@smm/shared'
import type { Queue } from 'bullmq'

/** BullMQ queues (prefix = QUEUE_PREFIX). DESIGN §7.1. */
export const QUEUE = {
  publishTiktok: 'publish-tiktok',
  publishInstagram: 'publish-instagram',
  publishFacebook: 'publish-facebook',
  publishYoutube: 'publish-youtube',
  scheduler: 'scheduler',
  driveIndex: 'drive-index',
  oauth: 'oauth',
} as const
export type QueueName = (typeof QUEUE)[keyof typeof QUEUE]
export const ALL_QUEUES: QueueName[] = Object.values(QUEUE)

/** DI token: `Record<QueueName, Queue>` (for code that picks a queue at runtime, e.g. by platform). */
export const QUEUES = Symbol('QUEUES')
export type Queues = Record<QueueName, Queue>

export const publishQueueName = (platform: Platform): QueueName => `publish-${platform}` as QueueName

/** Job names. */
export const JOB = {
  publish: 'publish',
  sweep: 'sweep',
  accountHealth: 'account-health',
  insightsSync: 'insights-sync',
  commentsSync: 'comments-sync',
  oauthGc: 'oauth-gc',
  driveIndex: 'index',
  oauthComplete: 'complete',
} as const

/**
 * Publish job payload. The worker's claim must match `armSeq` (and the target must still be scheduled/processing on a
 * non-deleted post): older jobs of the same target are stale and no-op.
 */
export type PublishJobData = { targetId: string; attempt: number; scheduleVersion: number; armSeq: number }

/**
 * Custom BullMQ job id of a publish job: `t-<targetId>-a<attempt>-v<scheduleVersion>-r<armSeq>`.
 * BullMQ rejects `:` in custom ids; `armSeq` makes every arm unique, because BullMQ silently ignores an add whose id
 * still exists (completed jobs are kept 24 h, failed ones 7 days).
 */
export const publishJobId = (t: { id: string; attempt: number; scheduleVersion: number; armSeq: number }) => `t-${t.id}-a${t.attempt}-v${t.scheduleVersion}-r${t.armSeq}`

/**
 * Periodic job schedulers (drive-index, insights-sync, account-health, oauth-gc) run once immediately when upserted,
 * which would rewrite seeded figures ("Synced 2 min ago", the YouTube outage demo). With a fixed clock only `sweep`
 * may be registered; the others run on explicit triggers (endpoints, `POST /api/dev/clock`).
 */
export const periodicSchedulersEnabled = (clockMode: 'system' | 'fixed' | 'offset') => clockMode !== 'fixed'

/** Non-BullMQ Redis keys. The app Redis client prefixes them with `${QUEUE_PREFIX}:` automatically. */
export const REDIS_KEY = {
  clockOverride: 'clock:override',
  /** Per attempt: a restore/retry (attempt+1) is never killed by the flag of the attempt it replaced. */
  cancel: (targetId: string, attempt: number) => `cancel:${targetId}:${attempt}`,
  tokenLock: (accountId: string) => `lock:token:${accountId}`,
  accountSemaphore: (accountId: string) => `sem:acct:${accountId}`,
} as const
