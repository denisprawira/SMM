import { Module } from '@nestjs/common'
import { DriveImageResolver } from './drive-images.js'
import { IntegrationsController } from './integrations.controller.js'
import { IntegrationsService } from './integrations.service.js'
import { MailerPort, mailerProvider, SandboxMailer, SmtpMailerStub } from './mailer.js'
import { NotificationsController, SlackSettingsController } from './notifications.controller.js'
import { NotificationsService } from './notifications.service.js'
import { ProfileController } from './profile.controller.js'
import { ProfileService } from './profile.service.js'
import { SlackChannelsService } from './slack-channels.service.js'
import { InvitesController, TeamController } from './team.controller.js'
import { TeamService } from './team.service.js'
import { WorkspaceController } from './workspace.controller.js'
import { WorkspaceService } from './workspace.service.js'

/** Settings & team (W1): endpoints #50–#62, #55b, #55c; `MailerPort` (sandbox outbox / live SMTP stub). */
@Module({
  controllers: [WorkspaceController, TeamController, InvitesController, ProfileController, NotificationsController, SlackSettingsController, IntegrationsController],
  providers: [
    WorkspaceService,
    TeamService,
    ProfileService,
    NotificationsService,
    IntegrationsService,
    SlackChannelsService,
    DriveImageResolver,
    SandboxMailer,
    SmtpMailerStub,
    mailerProvider,
  ],
  // SandboxMailer: the sandbox outbox, for a dev/inspection endpoint or tests.
  exports: [MailerPort, SandboxMailer],
})
export class SettingsModule {}
