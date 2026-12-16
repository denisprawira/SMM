import { BullModule, getQueueToken } from '@nestjs/bullmq'
import { Global, Inject, Injectable, Module, type OnApplicationShutdown, type Provider } from '@nestjs/common'
import type { ConnectionOptions, Queue } from 'bullmq'
import type { Redis } from 'ioredis'
import { AppConfig } from '../../config/env.js'
import { PeriodicSchedulers } from './periodic-schedulers.service.js'
import { ALL_QUEUES, QUEUES, type Queues } from './queue-names.js'
import { REDIS, redisOptions, redisProvider } from './redis.provider.js'

export { QUEUES, type Queues } from './queue-names.js'

/**
 * Processors (BullMQ workers) only run when `APP_ROLE` is `all` or `worker`. Feature modules wrap their processor
 * providers: `providers: [MyService, ...workerProviders(MyProcessor)]`. Reads `process.env` at import time, which is
 * fine: `main.ts` loads the env file before importing the app, and the e2e harness sets env before importing it.
 */
export function workerProviders(...providers: Provider[]): Provider[] {
  return process.env.APP_ROLE === 'api' ? [] : providers
}

@Injectable()
class RedisShutdown implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}
  async onApplicationShutdown() {
    await this.redis.quit().catch(() => this.redis.disconnect())
  }
}

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (cfg: AppConfig) => ({ connection: redisOptions(cfg.env.REDIS_URL) as ConnectionOptions, prefix: cfg.env.QUEUE_PREFIX }),
    }),
    BullModule.registerQueue(...ALL_QUEUES.map((name) => ({ name }))),
  ],
  providers: [
    redisProvider,
    RedisShutdown,
    PeriodicSchedulers,
    {
      provide: QUEUES,
      inject: ALL_QUEUES.map((name) => getQueueToken(name)),
      useFactory: (...queues: Queue[]) => Object.fromEntries(ALL_QUEUES.map((name, i) => [name, queues[i]])) as Queues,
    },
  ],
  exports: [BullModule, REDIS, QUEUES, PeriodicSchedulers],
})
export class QueueModule {}
