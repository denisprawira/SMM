import { Inject, Injectable, Logger } from '@nestjs/common'
import { accountLabel, type Platform } from '@smm/shared'
import type { OAuthEndReason, SocialAccount } from '@smm/shared/accounts'
import { OAuthEndReasonSchema } from '@smm/shared/accounts'
import { invalidTransition, notFound } from '../../common/app-errors.js'
import { canAccessAccount, type RequestContext } from '../../common/request-context.js'
import type { Prisma } from '../../generated/prisma/client.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { isProviderError } from '../../providers/provider-errors.js'
import { OAUTH_PROVIDER_FOR, OAUTH_PROVIDERS, PROFILE_PROVIDERS, type AccountCreds, type OAuthProvider, type ProfileProvider, type RegistryOAuthProviderId } from '../../providers/provider.types.js'
import { SandboxScenarioService } from '../../providers/sandbox/scenario.js'
import { TokenService } from '../../providers/token.service.js'
import { TargetTransitionsService } from '../publishing/core/target-transitions.service.js'
import { toAccountDto, type AccountRow } from './account-format.js'

type Actor = Pick<RequestContext, 'userId' | 'workspaceId'>
type Scope = Pick<RequestContext, 'workspaceId'>

export const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** Rows read for DTOs: the account, who disconnected it, and whether it has targets on non-deleted posts. */
const DTO_INCLUDE = {
  disconnectedBy: { select: { name: true } },
  _count: { select: { targets: { where: { post: { deletedAt: null } } } } },
} satisfies Prisma.SocialAccountInclude

type DtoRow = Prisma.SocialAccountGetPayload<{ include: typeof DTO_INCLUDE }>

/** Accounts whose token can't be renewed silently once it lapses (DESIGN §6.2): reauth 3 days before expiry. */
export const NO_SILENT_REFRESH: readonly Platform[] = ['instagram', 'facebook']
export const META_REAUTH_WINDOW_MS = 3 * 86_400_000

/**
 * Social accounts: reads (#25, #26), refresh (#30), disconnect (#31), remove (#32). OAuth flows (connect, reconnect,
 * cancel, completion) live in `AccountConnectionsService`. Every query is scoped by the caller's workspace; foreign
 * ids are 404.
 */
@Injectable()
export class AccountsService {
  private readonly logger = new Logger(AccountsService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly tokens: TokenService,
    private readonly transitions: TargetTransitionsService,
    @Inject(PROFILE_PROVIDERS) private readonly profiles: Record<Platform, ProfileProvider>,
    @Inject(OAUTH_PROVIDERS) private readonly oauth: Record<RegistryOAuthProviderId, OAuthProvider>,
  ) {}

  /* ── DTOs ────────────────────────────────────────────────────────── */

  private async formatContext(workspaceId: string) {
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timeZone: true } })
    return { now: this.clock.now(), timeZone: ws?.timeZone ?? 'America/New_York' }
  }

  private toDto(row: DtoRow, ctx: { now: Date; timeZone: string }): SocialAccount {
    return toAccountDto({ ...(row as unknown as AccountRow), platform: row.platform as Platform }, row._count.targets > 0, ctx)
  }

  /** DTOs of `ids` (non-deleted, this workspace) in the given order; unknown ids are left out. */
  async dtos(workspaceId: string, ids: string[]): Promise<SocialAccount[]> {
    if (ids.length === 0) return []
    const [rows, fmt] = await Promise.all([this.prisma.socialAccount.findMany({ where: { id: { in: ids }, workspaceId, deletedAt: null }, include: DTO_INCLUDE }), this.formatContext(workspaceId)])
    const byId = new Map(rows.map((r) => [r.id, r]))
    return ids.flatMap((id) => {
      const r = byId.get(id)
      return r ? [this.toDto(r, fmt)] : []
    })
  }

  async dto(workspaceId: string, id: string): Promise<SocialAccount> {
    const [dto] = await this.dtos(workspaceId, [id])
    if (!dto) throw notFound(`No social account with id “${id}”.`)
    return dto
  }

  /** DTO of a row that may already be deleted (cancel / remove return the row as it was). */
  async dtoOf(row: { id: string; workspaceId: string }, override: Partial<AccountRow> = {}): Promise<SocialAccount> {
    const [full, fmt] = await Promise.all([this.prisma.socialAccount.findUnique({ where: { id: row.id }, include: DTO_INCLUDE }), this.formatContext(row.workspaceId)])
    if (!full) throw notFound(`No social account with id “${row.id}”.`)
    return toAccountDto({ ...(full as unknown as AccountRow), platform: full.platform as Platform, ...override }, full._count.targets > 0, fmt)
  }

  /* ── #25 / #26 ───────────────────────────────────────────────────── */

  /** #25: every non-deleted account of the workspace, in insertion order (the web groups them by platform). */
  async list(ctx: Scope): Promise<SocialAccount[]> {
    await this.deriveReauth(ctx.workspaceId)
    const [rows, fmt] = await Promise.all([
      this.prisma.socialAccount.findMany({ where: { workspaceId: ctx.workspaceId, deletedAt: null }, include: DTO_INCLUDE, orderBy: { position: 'asc' } }),
      this.formatContext(ctx.workspaceId),
    ])
    return rows.map((r) => this.toDto(r, fmt))
  }

  /**
   * #26 (polled while a consent popup is open). A pending connection that ended answers 404 with
   * `details.reason` (`cancelled`, `denied`, `already_connected`, `expired`, `failed`).
   */
  async get(ctx: Scope, id: string): Promise<SocialAccount> {
    await this.deriveReauth(ctx.workspaceId, id)
    const [dto] = await this.dtos(ctx.workspaceId, [id])
    if (dto) return dto
    const reason = await this.endReason(ctx.workspaceId, id)
    throw notFound(`No social account with id “${id}”.`, reason ? { reason } : {})
  }

  /** Why the pending connection `id` ended, from its OAuth state. */
  async endReason(workspaceId: string, pendingAccountId: string): Promise<OAuthEndReason | null> {
    const state = await this.prisma.oAuthState.findFirst({
      where: { workspaceId, purpose: 'account_connect', payload: { path: ['pendingAccountId'], equals: pendingAccountId } },
      orderBy: { createdAt: 'desc' },
    })
    if (!state) return null
    const r = OAuthEndReasonSchema.safeParse(asObject(state.payload).error)
    return r.success ? r.data : null
  }

  /* ── Reauth derivation (DESIGN §5.3: "daily + on read of reauth candidates") ── */

  /**
   * Cheap, offline rule applied on reads: a connected Meta account whose token expires within 3 days (no silent
   * refresh), or any connected account whose token has expired with no refresh token, needs reauthorization.
   * Accounts without a recorded expiry are left alone. Returns the flipped ids.
   */
  async deriveReauth(workspaceId?: string, onlyId?: string): Promise<string[]> {
    const now = this.clock.nowMs()
    const candidates = await this.prisma.socialAccount.findMany({
      where: {
        ...(workspaceId ? { workspaceId } : {}),
        ...(onlyId ? { id: onlyId } : {}),
        deletedAt: null,
        status: 'connected',
        reconnecting: false,
        tokenExpiresAt: { not: null, lte: new Date(now + META_REAUTH_WINDOW_MS) },
      },
      select: { id: true, workspaceId: true, platform: true, name: true, handle: true, tokenExpiresAt: true, refreshTokenEnc: true },
    })
    const due = candidates.filter((a) => (NO_SILENT_REFRESH.includes(a.platform as Platform) ? true : a.tokenExpiresAt!.getTime() <= now && !a.refreshTokenEnc))
    return this.markReauth(due)
  }

  /** Flip connected accounts to `reauth` and queue an `account_reauth` notification for each one that changed. */
  async markReauth(accounts: { id: string; workspaceId: string; platform: string; name: string; handle: string }[]): Promise<string[]> {
    const flipped: string[] = []
    for (const a of accounts) {
      const r = await this.prisma.socialAccount.updateMany({ where: { id: a.id, status: 'connected', reconnecting: false }, data: { status: 'reauth', syncing: false } })
      if (!r.count) continue
      flipped.push(a.id)
      await this.notifyReauth(a)
    }
    return flipped
  }

  /** Notification outbox row `account_reauth` (delivery reads it). */
  async notifyReauth(a: { id: string; workspaceId: string; platform: string; name: string; handle: string }) {
    await this.prisma.notification.create({ data: { workspaceId: a.workspaceId, eventId: 'account_reauth', payload: { accountId: a.id, platform: a.platform, label: accountLabel(a) } } })
  }

  /* ── #30 refresh ─────────────────────────────────────────────────── */

  /**
   * Pull fresh profile + audience for connected accounts (others, and accounts a restricted member can't access, are
   * skipped). A provider 401 / failed token refresh flips the account to `reauth`; other provider errors leave it as
   * it was. Returns the processed accounts in request order.
   */
  async refresh(ctx: RequestContext, ids: string[]): Promise<SocialAccount[]> {
    const rows = await this.prisma.socialAccount.findMany({ where: { id: { in: [...new Set(ids)] }, workspaceId: ctx.workspaceId, deletedAt: null, status: 'connected', reconnecting: false } })
    const targets = rows.filter((r) => canAccessAccount(ctx, r.id))
    if (targets.length === 0) return []
    await this.prisma.socialAccount.updateMany({ where: { id: { in: targets.map((t) => t.id) } }, data: { syncing: true } })
    await Promise.all(
      targets.map(async (row) => {
        const creds: AccountCreds = {
          id: row.id,
          workspaceId: row.workspaceId,
          platform: row.platform as Platform,
          externalId: row.externalId,
          name: row.name,
          accessToken: () => this.tokens.getAccessToken(row.id),
          meta: asObject(row.providerMeta),
          sandbox: SandboxScenarioService.accountFlags(row.providerMeta),
        }
        try {
          const p = await this.profiles[row.platform as Platform].fetch(creds)
          await this.prisma.socialAccount.update({
            where: { id: row.id },
            data: { syncing: false, lastSyncedAt: this.clock.now(), name: p.name || row.name, handle: p.handle || row.handle, initials: p.initials || row.initials, audienceCount: p.audienceCount ?? row.audienceCount, profileUrl: p.profileUrl || row.profileUrl },
          })
        } catch (e) {
          const code = isProviderError(e) ? e.code : null
          await this.prisma.socialAccount.update({ where: { id: row.id }, data: { syncing: false } })
          // ERR_TOKEN_EXPIRED: TokenService atomically marked `reauth` and queued the notification. ERR_REAUTH_REQUIRED:
          // the platform refused the token (401) while reading the profile.
          if (code === 'ERR_TOKEN_EXPIRED') {
            // TokenService owns the status transition and outbox event.
          } else if (code === 'ERR_REAUTH_REQUIRED') await this.markReauth([row])
          else this.logger.warn(`Refresh of ${row.id} failed: ${(e as Error).message}`)
        }
      }),
    )
    const order = ids.filter((id, i) => ids.indexOf(id) === i && targets.some((t) => t.id === id))
    return this.dtos(ctx.workspaceId, order)
  }

  /* ── #31 disconnect ──────────────────────────────────────────────── */

  /**
   * Connected / reauth accounts only. Revokes the platform grant (best effort; a Meta grant shared with other
   * connected accounts of the workspace is kept), drops the tokens, records who disconnected it, then pauses the
   * account's scheduled targets (`pausedReason = account_disconnected`).
   */
  async disconnect(ctx: Actor, id: string): Promise<SocialAccount> {
    const row = await this.prisma.socialAccount.findFirst({ where: { id, workspaceId: ctx.workspaceId, deletedAt: null } })
    if (!row) throw notFound(`No social account with id “${id}”.`)
    if (!(row.status === 'connected' || row.status === 'reauth') || row.reconnecting) throw invalidTransition('Only connected accounts can be disconnected.', { status: row.status })
    await this.revokeGrant(row)
    const r = await this.prisma.socialAccount.updateMany({
      where: { id, status: { in: ['connected', 'reauth'] }, reconnecting: false, deletedAt: null },
      data: { status: 'disconnected', disconnectedAt: this.clock.now(), disconnectedById: ctx.userId, syncing: false, accessTokenEnc: null, refreshTokenEnc: null, tokenExpiresAt: null },
    })
    if (!r.count) throw invalidTransition('The account changed while disconnecting. Try again.')
    await this.transitions.pauseForAccount(id, ctx.userId)
    return this.dto(ctx.workspaceId, id)
  }

  private async revokeGrant(row: { id: string; workspaceId: string; platform: string; providerMeta: unknown }) {
    try {
      const metaUser = asObject(row.providerMeta).metaUserId
      if (typeof metaUser === 'string') {
        const sharing = await this.prisma.socialAccount.count({
          where: { workspaceId: row.workspaceId, id: { not: row.id }, deletedAt: null, status: { not: 'disconnected' }, providerMeta: { path: ['metaUserId'], equals: metaUser } },
        })
        if (sharing > 0) return
      }
      const token = await this.tokens.accountRefreshToken(row.id)
      if (token) await this.oauth[OAUTH_PROVIDER_FOR[row.platform as Platform]].revoke(token)
    } catch (e) {
      this.logger.warn(`Revoking ${row.id} failed (tokens are dropped anyway): ${(e as Error).message}`)
    }
  }

  /* ── #32 remove ──────────────────────────────────────────────────── */

  /**
   * Disconnected accounts only: soft delete (target history keeps its labels), drop the account from analytics
   * groups and from members' / invites' account access lists. The partial unique index lets the same platform
   * account be connected again later as a new row.
   */
  async remove(ctx: Actor, id: string): Promise<SocialAccount> {
    const row = await this.prisma.socialAccount.findFirst({ where: { id, workspaceId: ctx.workspaceId, deletedAt: null } })
    if (!row) throw notFound(`No social account with id “${id}”.`)
    if (row.status !== 'disconnected') throw invalidTransition('Disconnect the account before removing it.', { status: row.status })
    const dto = await this.dto(ctx.workspaceId, id)
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.socialAccount.updateMany({ where: { id, status: 'disconnected', deletedAt: null }, data: { deletedAt: this.clock.now() } })
      if (!r.count) throw invalidTransition('The account changed while removing it. Try again.')
      await tx.accountGroupMember.deleteMany({ where: { accountId: id } })
      await tx.$executeRaw`UPDATE memberships SET "accessAccountIds" = array_remove("accessAccountIds", ${id}) WHERE "workspaceId" = ${ctx.workspaceId} AND ${id} = ANY("accessAccountIds")`
      await tx.$executeRaw`UPDATE invites SET "accessAccountIds" = array_remove("accessAccountIds", ${id}) WHERE "workspaceId" = ${ctx.workspaceId} AND ${id} = ANY("accessAccountIds")`
    })
    return dto
  }
}
