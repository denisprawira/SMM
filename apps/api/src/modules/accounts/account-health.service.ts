import { Injectable, Logger } from '@nestjs/common'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { isProviderError } from '../../providers/provider-errors.js'
import { TokenService } from '../../providers/token.service.js'
import { AccountsService, NO_SILENT_REFRESH } from './accounts.service.js'

/** Local hour (0–23) of `at` in `timeZone`. */
const hourIn = (at: Date, timeZone: string) => Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(at))

/**
 * `account-health` job (DESIGN §5.3 Accounts: "daily + on read of reauth candidates"). Daily at 06:00 workspace
 * time: Meta accounts whose token expires within 3 days → `reauth`; TikTok / YouTube accounts whose access token has
 * lapsed are refreshed now (a refresh the platform refuses flips them to `reauth`). Each flip queues an
 * `account_reauth` notification.
 */
@Injectable()
export class AccountHealthService {
  private readonly logger = new Logger(AccountHealthService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly tokens: TokenService,
    private readonly accounts: AccountsService,
  ) {}

  /** Hourly trigger: runs `check()` for the workspaces where it is 06:xx now. */
  async runScheduled(): Promise<string[]> {
    const now = this.clock.now()
    const workspaces = await this.prisma.workspace.findMany({ select: { id: true, timeZone: true } })
    const flipped: string[] = []
    for (const ws of workspaces) if (hourIn(now, ws.timeZone) === 6) flipped.push(...(await this.check(ws.id)))
    return flipped
  }

  /** One workspace (or all): returns the accounts that now need reauthorization. */
  async check(workspaceId?: string): Promise<string[]> {
    const flipped = await this.accounts.deriveReauth(workspaceId)
    const lapsed = await this.prisma.socialAccount.findMany({
      where: {
        ...(workspaceId ? { workspaceId } : {}),
        deletedAt: null,
        status: 'connected',
        reconnecting: false,
        platform: { notIn: [...NO_SILENT_REFRESH] },
        refreshTokenEnc: { not: null },
        tokenExpiresAt: { lte: this.clock.now() },
      },
      select: { id: true, workspaceId: true, platform: true, name: true, handle: true },
    })
    for (const a of lapsed) {
      try {
        await this.tokens.getAccessToken(a.id)
      } catch (e) {
        if (isProviderError(e) && e.code === 'ERR_TOKEN_EXPIRED') {
          // TokenService already changed the connected account and queued its notification.
          flipped.push(a.id)
        } else {
          this.logger.warn(`Token refresh for ${a.id} failed: ${(e as Error).message}`)
        }
      }
    }
    return flipped
  }
}
