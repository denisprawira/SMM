import type { Provider } from '@nestjs/common'
import { Redis, type RedisOptions } from 'ioredis'
import { AppConfig } from '../../config/env.js'

/** DI token of the app Redis client (clock override, locks, cancel flags, semaphores). */
export const REDIS = Symbol('REDIS')

/** ioredis options from `REDIS_URL` (BullMQ needs `maxRetriesPerRequest: null`). */
export function redisOptions(url: string): RedisOptions {
  const u = new URL(url)
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(u.pathname.length > 1 ? { db: Number(u.pathname.slice(1)) } : {}),
    ...(u.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  }
}

/**
 * The app client namespaces every key with `${QUEUE_PREFIX}:` (BullMQ connections must not use `keyPrefix`,
 * they use the queue `prefix` instead), so parallel e2e runs never see each other's keys.
 */
export function createAppRedis(cfg: AppConfig) {
  return new Redis({ ...redisOptions(cfg.env.REDIS_URL), keyPrefix: `${cfg.env.QUEUE_PREFIX}:`, lazyConnect: false })
}

export const redisProvider: Provider = {
  provide: REDIS,
  inject: [AppConfig],
  useFactory: (cfg: AppConfig) => createAppRedis(cfg),
}
