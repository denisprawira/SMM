import { Global, Module } from '@nestjs/common'
import type { Redis } from 'ioredis'
import { AppConfig } from '../config/env.js'
import { ClockService } from '../infra/clock/clock.service.js'
import { TokenCipher } from '../infra/crypto/token-cipher.service.js'
import { PrismaService } from '../infra/prisma/prisma.service.js'
import { QUEUES, type Queues } from '../infra/queue/queue.module.js'
import { REDIS } from '../infra/queue/redis.provider.js'
import { buildProviders } from './provider-registry.js'
import { COMMENTS_PROVIDERS, DRIVE_PROVIDER, INSIGHTS_PROVIDERS, OAUTH_PROVIDERS, PROFILE_PROVIDERS, PROVIDER_BUNDLE, PUBLISHERS, type ProviderBundle } from './provider.types.js'
import { SandboxScenarioService } from './sandbox/scenario.js'
import { TokenService } from './token.service.js'

/**
 * Binds the provider DI tokens to sandbox or live implementations by `PROVIDER_MODE` (DESIGN §6.1).
 * Inject with `@Inject(PUBLISHERS) publishers: Record<Platform, PublisherProvider>` etc.
 */
@Global()
@Module({
  providers: [
    SandboxScenarioService,
    {
      provide: PROVIDER_BUNDLE,
      inject: [AppConfig, PrismaService, ClockService, REDIS, TokenCipher, QUEUES, SandboxScenarioService],
      useFactory: (cfg: AppConfig, prisma: PrismaService, clock: ClockService, redis: Redis, cipher: TokenCipher, queues: Queues, scenario: SandboxScenarioService) =>
        buildProviders({ cfg, prisma, clock, redis, cipher, queues, scenario }),
    },
    { provide: DRIVE_PROVIDER, inject: [PROVIDER_BUNDLE], useFactory: (b: ProviderBundle) => b.drive },
    { provide: OAUTH_PROVIDERS, inject: [PROVIDER_BUNDLE], useFactory: (b: ProviderBundle) => b.oauth },
    { provide: PUBLISHERS, inject: [PROVIDER_BUNDLE], useFactory: (b: ProviderBundle) => b.publishers },
    { provide: PROFILE_PROVIDERS, inject: [PROVIDER_BUNDLE], useFactory: (b: ProviderBundle) => b.profiles },
    { provide: INSIGHTS_PROVIDERS, inject: [PROVIDER_BUNDLE], useFactory: (b: ProviderBundle) => b.insights },
    { provide: COMMENTS_PROVIDERS, inject: [PROVIDER_BUNDLE], useFactory: (b: ProviderBundle) => b.comments },
    TokenService,
  ],
  exports: [SandboxScenarioService, PROVIDER_BUNDLE, DRIVE_PROVIDER, OAUTH_PROVIDERS, PUBLISHERS, PROFILE_PROVIDERS, INSIGHTS_PROVIDERS, COMMENTS_PROVIDERS, TokenService],
})
export class ProvidersModule {}
