import { Module } from '@nestjs/common'
import { HealthController } from './health.controller.js'
import { SessionController } from './session.controller.js'
import { SessionService } from './session.service.js'

@Module({ controllers: [SessionController, HealthController], providers: [SessionService], exports: [SessionService] })
export class SessionModule {}
