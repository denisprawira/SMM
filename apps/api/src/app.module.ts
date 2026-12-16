import { Module } from '@nestjs/common'
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core'
import { LoggerModule } from 'nestjs-pino'
import { AuthModule } from './auth/auth.module.js'
import { SessionGuard } from './auth/session.guard.js'
import { ApiExceptionFilter } from './common/api-exception.filter.js'
import { OriginGuard } from './common/origin.guard.js'
import { ResponseSchemaInterceptor } from './common/response-schema.js'
import { RolesGuard } from './common/roles.guard.js'
import { SandboxLatencyInterceptor } from './common/sandbox-latency.interceptor.js'
import { ConfigModule } from './config/config.module.js'
import { AppConfig } from './config/env.js'
import { ClockModule } from './infra/clock/clock.module.js'
import { CryptoModule } from './infra/crypto/crypto.module.js'
import { PrismaModule } from './infra/prisma/prisma.module.js'
import { QueueModule } from './infra/queue/queue.module.js'
import { AccountsModule } from './modules/accounts/accounts.module.js'
import { AnalyticsModule } from './modules/analytics/analytics.module.js'
import { CalendarModule } from './modules/calendar/calendar.module.js'
import { CreatePostModule } from './modules/create-post/create-post.module.js'
import { DevModule } from './modules/dev/dev.module.js'
import { DriveModule } from './modules/drive/drive.module.js'
import { EngagementModule } from './modules/engagement/engagement.module.js'
import { MonitoringModule } from './modules/monitoring/monitoring.module.js'
import { OverviewModule } from './modules/overview/overview.module.js'
import { PublishingCoreModule } from './modules/publishing/core/publishing-core.module.js'
import { PublishingPipelineModule } from './modules/publishing/pipeline/publishing-pipeline.module.js'
import { SessionModule } from './modules/session/session.module.js'
import { SettingsModule } from './modules/settings/settings.module.js'
import { ProvidersModule } from './providers/providers.module.js'

/** Pino with secret redaction (tokens never reach logs). */
const logger = LoggerModule.forRootAsync({
  inject: [AppConfig],
  useFactory: (cfg: AppConfig) => ({
    pinoHttp: {
      level: cfg.env.LOG_LEVEL,
      redact: ['*.accessToken*', '*.refreshToken*', 'req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
      autoLogging: { ignore: (req) => req.url === '/api/health' },
      ...(cfg.env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty', options: { singleLine: true, translateTime: 'SYS:HH:MM:ss' } } } : {}),
    },
  }),
})

@Module({
  imports: [
    // infrastructure (global)
    ConfigModule,
    logger,
    PrismaModule,
    QueueModule,
    ClockModule,
    CryptoModule,
    ProvidersModule,
    AuthModule,
    PublishingCoreModule,
    // features — every package's module is wired here by the foundation; packages never edit this file
    SessionModule,
    SettingsModule,
    AccountsModule,
    DriveModule,
    AnalyticsModule,
    EngagementModule,
    OverviewModule,
    CalendarModule,
    CreatePostModule,
    MonitoringModule,
    PublishingPipelineModule,
    DevModule,
  ],
  providers: [
    // Guard order: CSRF origin → session → role.
    { provide: APP_GUARD, useClass: OriginGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: SandboxLatencyInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseSchemaInterceptor },
  ],
})
export class AppModule {}
