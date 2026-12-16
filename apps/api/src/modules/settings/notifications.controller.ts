import { Controller, Get, Patch, Put } from '@nestjs/common'
import {
  NotificationEventIdSchema,
  NotificationEventSchema,
  NotificationSettingsSchema,
  SetSlackChannelBodySchema,
  SlackChannelListSchema,
  SlackDestinationSchema,
  ToggleNotificationBodySchema,
  type NotificationEvent,
  type NotificationSettings,
  type SetSlackChannelBody,
  type SlackChannel,
  type SlackDestination,
  type ToggleNotificationBody,
} from '@smm/shared/settings'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { ZBody, ZParam } from '../../common/zod.decorators.js'
import { NotificationsService } from './notifications.service.js'

/** #57–#58 `/api/me/notifications` (own preferences: any role). */
@Controller('me/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  /** #57 */
  @Get()
  @SandboxLatency(250)
  @ResponseSchema(NotificationSettingsSchema)
  get(@Ctx() ctx: RequestContext): Promise<NotificationSettings> {
    return this.notifications.get(ctx)
  }

  /** #58 */
  @Patch('events/:eventId')
  @SandboxLatency(300)
  @ResponseSchema(NotificationEventSchema)
  toggle(@Ctx() ctx: RequestContext, @ZParam('eventId', NotificationEventIdSchema) eventId: string, @ZBody(ToggleNotificationBodySchema) body: ToggleNotificationBody): Promise<NotificationEvent> {
    return this.notifications.toggle(ctx, eventId, body.channel, body.on)
  }
}

/** #59–#60 `/api/settings/notifications/slack` (workspace destination). */
@Controller('settings/notifications/slack')
export class SlackSettingsController {
  constructor(private readonly notifications: NotificationsService) {}

  /** #59 */
  @Put()
  @Roles('admin')
  @SandboxLatency(500)
  @ResponseSchema(SlackDestinationSchema)
  set(@Ctx() ctx: RequestContext, @ZBody(SetSlackChannelBodySchema) body: SetSlackChannelBody): Promise<SlackDestination> {
    return this.notifications.setSlackChannel(ctx, body.channel)
  }

  /** #60 */
  @Get('channels')
  @SandboxLatency(250)
  @ResponseSchema(SlackChannelListSchema)
  channels(): Promise<SlackChannel[]> {
    return this.notifications.channels()
  }
}
