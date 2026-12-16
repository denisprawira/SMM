import { Module } from '@nestjs/common'
import { CalendarController, CalendarPostController } from './calendar.controller.js'
import { CalendarService } from './calendar.service.js'

@Module({ controllers: [CalendarController, CalendarPostController], providers: [CalendarService], exports: [CalendarService] })
export class CalendarModule {}
