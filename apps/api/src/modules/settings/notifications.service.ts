import { Injectable } from '@nestjs/common'
import { NOTIFICATION_CATALOG, type NotificationChannel, type NotificationChannels, type NotificationEvent, type NotificationSettings, type SlackChannel, type SlackDestination } from '@smm/shared/settings'
import { notFound, unprocessable } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { SlackChannelsService } from './slack-channels.service.js'

type Pref = { eventId: string; inApp: boolean; email: boolean; slack: boolean }

const eventDto = (e: (typeof NOTIFICATION_CATALOG)[number], pref: Pref | undefined): NotificationEvent => ({
  id: e.id,
  group: e.group,
  title: e.title,
  description: e.description,
  channels: pref ? { inApp: pref.inApp, email: pref.email, slack: pref.slack } : { ...e.defaults },
})

/** Settings › Notification preferences (#57–#60): per-user, per-workspace prefs over the shared catalog + Slack. */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly slack: SlackChannelsService,
  ) {}

  /** #57 — catalog order; cells without a stored preference show the catalog default. */
  async get(ctx: RequestContext): Promise<NotificationSettings> {
    const [prefs, ws] = await Promise.all([
      this.prisma.notificationPreference.findMany({ where: { userId: ctx.userId, workspaceId: ctx.workspaceId } }),
      this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { slackChannel: true, slackWorkspaceName: true } }),
    ])
    const byId = new Map(prefs.map((p) => [p.eventId, p]))
    return {
      events: NOTIFICATION_CATALOG.map((e) => eventDto(e, byId.get(e.id))),
      slack: { channel: ws?.slackChannel ?? '', workspace: ws?.slackWorkspaceName ?? '' },
    }
  }

  /** #58 — upserts one cell (a first change stores the event's other channels at their defaults). */
  async toggle(ctx: RequestContext, eventId: string, channel: NotificationChannel, on: boolean): Promise<NotificationEvent> {
    const event = NOTIFICATION_CATALOG.find((e) => e.id === eventId)
    if (!event) throw notFound(`No notification event “${eventId}”.`)
    const key = { userId_workspaceId_eventId: { userId: ctx.userId, workspaceId: ctx.workspaceId, eventId } }
    const created: NotificationChannels = { ...event.defaults, [channel]: on }
    const pref = await this.prisma.notificationPreference.upsert({
      where: key,
      create: { userId: ctx.userId, workspaceId: ctx.workspaceId, eventId, ...created },
      update: { [channel]: on },
    })
    return eventDto(event, pref)
  }

  /** #59 — the channel must be one the workspace's Slack exposes (sandbox: the 4 seed channels). */
  async setSlackChannel(ctx: RequestContext, channel: string): Promise<SlackDestination> {
    if (!(await this.slack.isAllowed(channel))) throw unprocessable(`Relay can’t post to ${channel}. Pick a channel from the list.`, { channel })
    const ws = await this.prisma.workspace.update({ where: { id: ctx.workspaceId }, data: { slackChannel: channel }, select: { slackChannel: true, slackWorkspaceName: true } })
    return { channel: ws.slackChannel ?? channel, workspace: ws.slackWorkspaceName ?? '' }
  }

  /** #60 */
  channels(): Promise<SlackChannel[]> {
    return this.slack.list()
  }
}
