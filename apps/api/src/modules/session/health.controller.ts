import { Controller, Get, Inject } from '@nestjs/common'
import { HealthSchema, type Health } from '@smm/shared'
import type { Redis } from 'ioredis'
import { Public } from '../../common/public.decorator.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { AppConfig } from '../../config/env.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { REDIS } from '../../infra/queue/redis.provider.js'

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly cfg: AppConfig,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** #1 — public; the sign-in page reads `providerMode` to offer sandbox login. */
  @Public()
  @Get()
  @ResponseSchema(HealthSchema)
  async health(): Promise<Health> {
    const [db, redis] = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`.then(
        () => true,
        () => false,
      ),
      this.redis.ping().then(
        (r) => r === 'PONG',
        () => false,
      ),
    ])
    return { ok: db && redis, db, redis, providerMode: this.cfg.providerMode, clock: { now: this.clock.now().toISOString(), mode: this.clock.mode() } }
  }
}
