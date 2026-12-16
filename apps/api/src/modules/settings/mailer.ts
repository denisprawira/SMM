import { Injectable, Logger } from '@nestjs/common'
import { AppConfig } from '../../config/env.js'

/** One outgoing email (invites today; notification digests later). Never contains secrets other than the link. */
export type OutgoingMail = {
  kind: 'invite'
  to: string
  subject: string
  text: string
  /** Structured fields for tests / the dev outbox (e.g. `{ inviteId, url }`). */
  meta: Record<string, string>
}

export type SentMail = OutgoingMail & { sentAt: string }

/**
 * Email delivery port (DESIGN §5.3 "Settings"). Inject `MailerPort`; `SettingsModule` binds it to the sandbox outbox
 * or, in live mode, to the SMTP adapter stub.
 */
export abstract class MailerPort {
  abstract send(mail: OutgoingMail): Promise<void>
}

const OUTBOX_LIMIT = 100

/** Sandbox: nothing leaves the process. Mails are logged and kept in an in-memory outbox (newest last). */
@Injectable()
export class SandboxMailer extends MailerPort {
  private readonly logger = new Logger('Mailer')
  private readonly sent: SentMail[] = []

  async send(mail: OutgoingMail): Promise<void> {
    this.sent.push({ ...mail, sentAt: new Date().toISOString() })
    if (this.sent.length > OUTBOX_LIMIT) this.sent.splice(0, this.sent.length - OUTBOX_LIMIT)
    this.logger.log(`[sandbox outbox] ${mail.kind} → ${mail.to}: ${mail.subject}${mail.meta.url ? ` (${mail.meta.url})` : ''}`)
  }

  /** Newest last. */
  outbox(): readonly SentMail[] {
    return this.sent
  }

  clear() {
    this.sent.length = 0
  }
}

/** Live: an SMTP adapter is out of scope for now — log that the mail was not delivered (the link can be copied). */
@Injectable()
export class SmtpMailerStub extends MailerPort {
  private readonly logger = new Logger('Mailer')

  async send(mail: OutgoingMail): Promise<void> {
    this.logger.warn(`SMTP delivery is not configured; ${mail.kind} email to ${mail.to} was not sent. Use “Copy invite link” instead.`)
  }
}

export const mailerProvider = {
  provide: MailerPort,
  inject: [AppConfig, SandboxMailer, SmtpMailerStub],
  useFactory: (cfg: AppConfig, sandbox: SandboxMailer, smtp: SmtpMailerStub): MailerPort => (cfg.isSandbox ? sandbox : smtp),
}
