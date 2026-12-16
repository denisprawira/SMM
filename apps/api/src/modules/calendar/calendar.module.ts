import { Module } from '@nestjs/common'
import { CalendarController, CalendarPostController } from './calendar.controller.js'
import { CalendarService } from './calendar.service.js'
import { PlatformDeleteService } from './platform-delete.service.js'

@Module({ controllers: [CalendarController, CalendarPostController], providers: [CalendarService, PlatformDeleteService], exports: [CalendarService] })
export class CalendarModule {}
