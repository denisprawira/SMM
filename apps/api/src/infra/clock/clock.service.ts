import { Inject, Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common'
import { dateInZone, type ClockInfo, type ClockMode } from '@smm/shared'
import type { Redis } from 'ioredis'
import { AppConfig } from '../../config/env.js'
import { REDIS_KEY } from '../queue/queue-names.js'
import { REDIS } from '../queue/redis.provider.js'

/** Persisted override (sandbox only): fixed → `nowMs`; offset → `nowMs + (Date.now() − setAtRealMs)`. */
type Override = { mode: 'fixed' | 'offset'; nowMs: number; setAtRealMs: number }

const CACHE_MS = 1000

/**
 * The one server clock (DESIGN §8). `system` = real time; `fixed` = pinned at `CLOCK_NOW`; `offset` = starts at
 * `CLOCK_NOW` and ticks. A sandbox override set through `/api/dev/clock` lives in Redis so API and worker processes
 * agree; each process re-reads it at most once per second.
 */
@Injectable()
export class ClockService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(ClockService.name)
  private readonly bootRealMs = Date.now()
  private override: Override | null = null
  private fetchedAt = 0
  private refreshing: Promise<void> | null = null
  private closed = false
  /** Bumped by set()/reset() so an in-flight Redis read can never overwrite a newer local value. */
  private generation = 0

  constructor(
    private readonly cfg: AppConfig,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async onModuleInit() {
    await this.sync()
  }

  onApplicationShutdown() {
    this.closed = true
  }

  /** Current mode (an override wins over `CLOCK_MODE`). */
  mode(): ClockMode {
    this.maybeRefresh()
    return this.override?.mode ?? this.cfg.env.CLOCK_MODE
  }

  now(): Date {
    return new Date(this.nowMs())
  }

  nowMs(): number {
    this.maybeRefresh()
    const o = this.override
    if (o) return o.mode === 'fixed' ? o.nowMs : o.nowMs + (Date.now() - o.setAtRealMs)
    const base = Date.parse(this.cfg.env.CLOCK_NOW)
    switch (this.cfg.env.CLOCK_MODE) {
      case 'system':
        return Date.now()
      case 'fixed':
        return base
      case 'offset':
        return base + (Date.now() - this.bootRealMs)
    }
  }

  /** `YYYY-MM-DD` in `tz`. */
  today(tz: string): string {
    return dateInZone(this.now(), tz)
  }

  info(tz: string): ClockInfo {
    const nowMs = this.nowMs()
    const mode = this.mode()
    return { now: new Date(nowMs).toISOString(), nowMs, today: dateInZone(new Date(nowMs), tz), timeZone: tz, mode, frozen: mode === 'fixed' }
  }

  /** Sandbox only: move the clock and/or switch fixed ↔ offset. Persisted in Redis for every process. */
  async set(a: { now?: Date; mode?: 'fixed' | 'offset' }): Promise<void> {
    if (!this.cfg.isSandbox || this.cfg.isProduction) throw new Error('The clock can only be changed in sandbox mode')
    const current = this.nowMs()
    const currentMode = this.mode()
    const mode = a.mode ?? (currentMode === 'system' ? 'fixed' : currentMode)
    const next: Override = { mode, nowMs: a.now ? a.now.getTime() : current, setAtRealMs: Date.now() }
    this.generation++
    this.override = next
    this.fetchedAt = Date.now()
    await this.redis.set(REDIS_KEY.clockOverride, JSON.stringify(next))
  }

  /** Drop the override (back to `CLOCK_MODE`/`CLOCK_NOW`). Used by reseed. */
  async reset(): Promise<void> {
    this.generation++
    this.override = null
    this.fetchedAt = Date.now()
    await this.redis.del(REDIS_KEY.clockOverride)
  }

  /** Re-read the override from Redis now. */
  async sync(): Promise<void> {
    if (!this.cfg.isSandbox) return
    const generation = this.generation
    try {
      const raw = await this.redis.get(REDIS_KEY.clockOverride)
      if (generation !== this.generation) return
      this.override = raw ? (JSON.parse(raw) as Override) : null
    } catch (e) {
      if (!this.closed) this.logger.warn(`Could not read the clock override: ${(e as Error).message}`)
    }
    this.fetchedAt = Date.now()
  }

  private maybeRefresh() {
    if (!this.cfg.isSandbox || this.closed || this.refreshing || Date.now() - this.fetchedAt < CACHE_MS) return
    this.refreshing = this.sync().finally(() => {
      this.refreshing = null
    })
  }
}
