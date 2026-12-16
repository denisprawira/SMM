import { randomUUID } from 'node:crypto'
import { Inject, Injectable } from '@nestjs/common'
import type { Redis } from 'ioredis'
import { REDIS_KEY } from '../../../infra/queue/queue-names.js'
import { REDIS } from '../../../infra/queue/redis.provider.js'

/** One in-flight upload per account; the lease is renewed on progress (DESIGN §7.5 step 3). */
export const ACCOUNT_LEASE_MS = 30 * 60_000
/** A busy account delays the job by this much (+ jitter) without burning a BullMQ attempt (REVIEW W5-3). */
export const ACCOUNT_BUSY_DELAY_MS = 3000

const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`

/**
 * Per-account Redis semaphore (1 slot, `sem:acct:<id>`) and per-account fixed-window rate limits (TikTok: 6 `init`
 * calls per minute per user token). Keys go through the app Redis client, which prefixes `${QUEUE_PREFIX}:`.
 */
@Injectable()
export class AccountLocks {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Lease token when the slot was free, else null. */
  async acquire(accountId: string, leaseMs = ACCOUNT_LEASE_MS): Promise<string | null> {
    const token = randomUUID()
    const ok = await this.redis.set(REDIS_KEY.accountSemaphore(accountId), token, 'PX', leaseMs, 'NX')
    return ok ? token : null
  }

  /** Extend the lease (only while we still hold it). */
  async renew(accountId: string, token: string, leaseMs = ACCOUNT_LEASE_MS): Promise<boolean> {
    return (await this.redis.eval(RENEW, 1, REDIS_KEY.accountSemaphore(accountId), token, String(leaseMs))) === 1
  }

  async release(accountId: string, token: string): Promise<void> {
    await this.redis.eval(RELEASE, 1, REDIS_KEY.accountSemaphore(accountId), token)
  }

  /** Current holder's lease token (tests, diagnostics). */
  holder(accountId: string): Promise<string | null> {
    return this.redis.get(REDIS_KEY.accountSemaphore(accountId))
  }

  /**
   * Fixed one-minute window: counts one call for `key` and returns 0 when it is within `perMinute`, else the ms
   * until the next window (the call is not counted then).
   */
  async rateWait(key: string, perMinute: number, nowMs = Date.now()): Promise<number> {
    const window = Math.floor(nowMs / 60_000)
    const k = `rate:${key}:${window}`
    const n = await this.redis.incr(k)
    if (n === 1) await this.redis.pexpire(k, 61_000)
    if (n <= perMinute) return 0
    await this.redis.decr(k)
    return (window + 1) * 60_000 - nowMs
  }
}

const BUSY_DELAY_MAX_MS = 60_000

/**
 * Delay for the `n`th time a job found its account busy: 3 s doubling up to 60 s (each wake-up re-runs the preflight,
 * which calls Drive and, for TikTok, `creator_info`), plus up to 1 s jitter so an account's jobs don't wake together.
 */
export const busyDelay = (n = 0) => Math.min(ACCOUNT_BUSY_DELAY_MS * 2 ** Math.max(0, n), BUSY_DELAY_MAX_MS) + Math.floor(Math.random() * 1000)
