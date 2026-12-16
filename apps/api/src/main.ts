import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { Logger } from 'nestjs-pino'
import { AppModule } from './app.module.js'
import { configureApp } from './bootstrap.js'
import { AppConfig } from './config/env.js'

const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true })
app.useLogger(app.get(Logger))
configureApp(app)
app.enableShutdownHooks()
const cfg = app.get(AppConfig)
for (const w of cfg.warnings) app.get(Logger).warn(w)
await app.listen(cfg.env.PORT)
app.get(Logger).log(`Relay API on http://localhost:${cfg.env.PORT}/api (${cfg.providerMode}, clock ${cfg.env.CLOCK_MODE}, role ${cfg.env.APP_ROLE})`)
