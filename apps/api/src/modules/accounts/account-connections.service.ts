import { randomBytes } from 'node:crypto'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { accountLabel, PLATFORM_LABEL, type Platform } from '@smm/shared'
import type { ConnectAccountBody, ConnectAccountResult, OAuthEndReason, ReconnectResult } from '@smm/shared/accounts'
import type { Request, Response } from 'express'
import { conflict, invalidTransition, notFound } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import { AppConfig } from '../../config/env.js'
import { OAuthStateService, pkcePair } from '../../auth/oauth-state.service.js'
import type { ConnectionStatus, OAuthState, Prisma } from '../../generated/prisma/client.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { JOB, QUEUES, QUEUE, type Queues } from '../../infra/queue/queue-names.js'
import { OAUTH_PROVIDER_FOR, OAUTH_PROVIDERS, type AccountType, type OAuthProvider, type ProviderProfile, type RegistryOAuthProviderId, type TokenSet } from '../../providers/provider.types.js'
import { pickSandboxIdentity, sandboxAuthCode } from '../../providers/sandbox/oauth.sandbox.js'
import { SandboxScenarioService } from '../../providers/sandbox/scenario.js'
import { TokenService } from '../../providers/token.service.js'
import { TargetTransitionsService } from '../publishing/core/target-transitions.service.js'
import { AccountsService, asObject } from './accounts.service.js'

type Http = { req: Request; res: Response }
type Json = Record<string, unknown>
type ProfileWithTokens = ProviderProfile & { tokens?: TokenSet }
type Exchanged = TokenSet & { profiles: ProviderProfile[] }

/** Result of a completed (or failed) OAuth round trip — what the popup page posts to the app. */
export type OAuthOutcome = { ok: boolean; reason: OAuthEndReason | 'invalid_state' | null }

const RECONNECTABLE: ConnectionStatus[] = ['connected', 'reauth', 'disconnected']
/** OAuth states older than this past their expiry are deleted by `oauth-gc`. */
const STATE_RETENTION_MS = 86_400_000
const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz'

const newAccountId = () => `acc_${[...randomBytes(10)].map((b) => BASE36[b % 36]).join('')}`
const prismaCode = (e: unknown) => (e && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string' ? (e as { code: string }).code : null)
export const oauthJobId = (stateId: string) => `oauth-${stateId}`

/** Live placeholder until the platform reports the identity (DESIGN §5.3 Accounts, Connect). */
const LIVE_PLACEHOLDER_TYPE: Record<Platform, AccountType> = { tiktok: 'Creator', instagram: 'Business', facebook: 'Page', youtube: 'Channel' }

/** Keeps provider details in `providerMeta` but never tokens, transient flags or the profile's platform tag. */
function mergeMeta(previous: unknown, profileMeta: Json | undefined): Prisma.InputJsonObject {
  const meta: Json = { ...asObject(previous), ...profileMeta }
  delete meta.platform
  delete meta.reconnectError
  delete meta.tokens
  const sandbox = asObject(meta.sandbox)
  if (Object.keys(sandbox).length) {
    // A fresh consent clears the scenario's revoked-permission / failing-refresh flags (DESIGN §6.3).
    delete sandbox.permissionRevoked
    delete sandbox.tokenRefreshFails
    meta.sandbox = sandbox
  }
  return meta as Prisma.InputJsonObject
}

/**
 * Connect (#27), reconnect (#24), cancel (#28) and their completion (#29 popup callback in live mode, the delayed
 * `oauth:complete` job in sandbox), plus expiry of abandoned flows (`oauth-gc`).
 *
 * Connect inserts a pending `connecting` row right away, so refetches keep the card; completion fills it in, or
 * deletes it (denied, cancelled, already connected). Reconnect flips accounts to `connecting` + `reconnecting` and
 * restores their previous status when the consent fails. State rows record why a flow ended, so the polling client
 * gets `404 details.reason`.
 */
@Injectable()
export class AccountConnectionsService {
  private readonly logger = new Logger(AccountConnectionsService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly cfg: AppConfig,
    private readonly states: OAuthStateService,
    private readonly tokens: TokenService,
    private readonly scenario: SandboxScenarioService,
    private readonly transitions: TargetTransitionsService,
    private readonly accounts: AccountsService,
    @Inject(OAUTH_PROVIDERS) private readonly oauth: Record<RegistryOAuthProviderId, OAuthProvider>,
    @Inject(QUEUES) private readonly queues: Queues,
  ) {}

  private redirectUri(platform: Platform) {
    return this.cfg.publicUrl(`/api/oauth/${platform}/callback`)
  }

  private provider(platform: Platform) {
    return this.oauth[OAUTH_PROVIDER_FOR[platform]]
  }

  /** Sandbox: the "platform" approves after `delayMs` (BullMQ delayed job on the `oauth` queue). */
  private async enqueueSandboxCompletion(stateId: string, delayMs: number) {
    await this.queues[QUEUE.oauth].add(JOB.oauthComplete, { stateId }, { jobId: oauthJobId(stateId), delay: delayMs, removeOnComplete: true, removeOnFail: 100 })
  }

  /* ── #27 connect ─────────────────────────────────────────────────── */

  async connect(ctx: RequestContext, body: ConnectAccountBody, http?: Http): Promise<ConnectAccountResult> {
    const platform = body.platform
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: ctx.workspaceId }, select: { timeZone: true } })
    const provider = this.provider(platform)
    const pkce = pkcePair()
    // Sandbox shows the identity the simulated popup will sign in as (mock parity); live shows a placeholder.
    const taken = await this.prisma.socialAccount.findMany({ where: { workspaceId: ctx.workspaceId, platform, deletedAt: null }, select: { handle: true } })
    const identity = this.cfg.isSandbox
      ? pickSandboxIdentity(platform, taken.map((t) => t.handle))
      : { name: `${PLATFORM_LABEL[platform]} account`, handle: '', initials: '··', accountType: LIVE_PLACEHOLDER_TYPE[platform] }

    // Client-chosen ids are global keys: an id that exists anywhere is replaced (no existence leak, REVIEW W2-3).
    const exists = async (candidate: string) => !!(await this.prisma.socialAccount.findUnique({ where: { id: candidate }, select: { id: true } }))
    let id = (await exists(body.id)) ? newAccountId() : body.id
    for (let attempt = 0; ; attempt++) {
      const last = await this.prisma.socialAccount.aggregate({ where: { workspaceId: ctx.workspaceId }, _max: { position: true } })
      try {
        await this.prisma.socialAccount.create({
          data: {
            id,
            workspaceId: ctx.workspaceId,
            platform,
            externalId: null,
            name: identity.name,
            handle: identity.handle,
            initials: identity.initials,
            accountType: identity.accountType,
            status: 'connecting',
            audienceCount: null,
            audienceTz: ws.timeZone,
            position: (last._max.position ?? -1) + 1,
            createdAt: this.clock.now(),
          },
        })
        break
      } catch (e) {
        // P2002: a concurrent connect took this position (or id) — retry with max+1 (and a fresh id if needed).
        if (prismaCode(e) !== 'P2002' || attempt >= 5) throw e
        if (await exists(id)) id = newAccountId()
      }
    }

    const state = await this.states.create(
      { purpose: 'account_connect', platform, workspaceId: ctx.workspaceId, userId: ctx.userId, codeVerifier: pkce.verifier, payload: { pendingAccountId: id } },
      this.cfg.isSandbox ? undefined : http,
    )
    const authorizeUrl = provider.authorizeUrl({ state: state.id, codeChallenge: pkce.challenge, redirectUri: this.redirectUri(platform) })
    if (authorizeUrl === null) await this.enqueueSandboxCompletion(state.id, (await this.scenario.get(ctx.workspaceId)).oauthDelayMs)
    return { account: await this.accounts.dto(ctx.workspaceId, id), authorizeUrl }
  }

  /* ── #24 reconnect ───────────────────────────────────────────────── */

  /**
   * Connected / reauth / disconnected accounts only (else 409). One consent per TikTok / YouTube account; one consent
   * for every Instagram / Facebook account (Meta re-authorizes them together).
   */
  async reconnect(ctx: RequestContext, ids: string[], http?: Http): Promise<ReconnectResult> {
    const unique = [...new Set(ids)]
    const rows = await this.prisma.socialAccount.findMany({ where: { id: { in: unique }, workspaceId: ctx.workspaceId, deletedAt: null } })
    const missing = unique.find((id) => !rows.some((r) => r.id === id))
    if (missing) throw notFound(`No social account with id “${missing}”.`)
    const busy = rows.find((r) => !RECONNECTABLE.includes(r.status) || r.reconnecting)
    if (busy) throw invalidTransition(`${accountLabel(busy)} is already connecting.`, { accountId: busy.id, status: busy.status })
    const ordered = unique.map((id) => rows.find((r) => r.id === id)!)

    await this.prisma.$transaction(async (tx) => {
      for (const r of ordered) {
        const meta = asObject(r.providerMeta)
        delete meta.reconnectError
        const u = await tx.socialAccount.updateMany({
          where: { id: r.id, status: { in: RECONNECTABLE }, reconnecting: false, deletedAt: null },
          data: { status: 'connecting', reconnecting: true, syncing: false, providerMeta: meta as Prisma.InputJsonObject },
        })
        if (!u.count) throw invalidTransition(`${accountLabel(r)} is already connecting.`, { accountId: r.id })
      }
    })

    const groups = new Map<string, typeof ordered>()
    for (const r of ordered) {
      const key = OAUTH_PROVIDER_FOR[r.platform as Platform] === 'meta' ? 'meta' : r.id
      groups.set(key, [...(groups.get(key) ?? []), r])
    }
    const scenario = this.cfg.isSandbox ? await this.scenario.get(ctx.workspaceId) : null
    const authorizeUrls: ReconnectResult['authorizeUrls'] = []
    for (const group of groups.values()) {
      const first = group[0]!
      const platform = first.platform as Platform
      const pkce = pkcePair()
      const state = await this.states.create(
        {
          purpose: 'account_reconnect',
          platform,
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          codeVerifier: pkce.verifier,
          payload: { accountIds: group.map((g) => g.id), previous: Object.fromEntries(group.map((g) => [g.id, g.status])) },
        },
        this.cfg.isSandbox ? undefined : http,
      )
      const url = this.provider(platform).authorizeUrl({ state: state.id, codeChallenge: pkce.challenge, redirectUri: this.redirectUri(platform), reauth: true })
      if (url === null) await this.enqueueSandboxCompletion(state.id, scenario?.reconnectDelayMs ?? 1500)
      else authorizeUrls.push({ accountId: first.id, accountIds: group.map((g) => g.id), url })
    }
    return { accounts: await this.accounts.dtos(ctx.workspaceId, unique), authorizeUrls }
  }

  /* ── #28 cancel ──────────────────────────────────────────────────── */

  /**
   * Cancel a pending connection: delete the pending row and close its OAuth state, so a late callback is ignored and
   * the polling client sees `404 reason: 'cancelled'`. On an account that is being re-authorized, stop the reconnect
   * and restore its previous status (the popup was closed).
   */
  async cancel(ctx: RequestContext, id: string) {
    const row = await this.prisma.socialAccount.findFirst({ where: { id, workspaceId: ctx.workspaceId, deletedAt: null } })
    if (!row) throw notFound(`No social account with id “${id}”.`)
    if (row.status !== 'connecting') throw conflict('This account isn’t waiting for approval.', { status: row.status })

    if (row.reconnecting) {
      const state = await this.reconnectStateOf(ctx.workspaceId, id)
      await this.restore([id], state, 'cancelled')
      if (state) await this.closeReconnectStateIfDone(state)
      return this.accounts.dto(ctx.workspaceId, id)
    }

    const dto = await this.accounts.dtoOf(row)
    const removed = await this.deletePending(id)
    if (!removed) throw conflict('The account finished connecting.')
    await this.endConnectStates(ctx.workspaceId, id, 'cancelled')
    return dto
  }

  /** Remove a pending row (hard delete; it has no history — soft delete if anything references it). */
  private async deletePending(id: string): Promise<boolean> {
    try {
      const r = await this.prisma.socialAccount.deleteMany({ where: { id, status: 'connecting', reconnecting: false } })
      return r.count > 0
    } catch (e) {
      if (prismaCode(e) !== 'P2003') throw e
      const r = await this.prisma.socialAccount.updateMany({ where: { id, status: 'connecting', reconnecting: false, deletedAt: null }, data: { deletedAt: this.clock.now() } })
      return r.count > 0
    }
  }

  /** Mark every connect state of `pendingAccountId` as ended with `reason` (consumed, so callbacks are ignored). */
  private async endConnectStates(workspaceId: string, pendingAccountId: string, reason: OAuthEndReason) {
    const rows = await this.prisma.oAuthState.findMany({ where: { workspaceId, purpose: 'account_connect', payload: { path: ['pendingAccountId'], equals: pendingAccountId } } })
    for (const s of rows) {
      await this.prisma.oAuthState.update({ where: { id: s.id }, data: { consumedAt: s.consumedAt ?? this.clock.now(), payload: { ...asObject(s.payload), error: reason } as Prisma.InputJsonObject } })
      await this.queues[QUEUE.oauth].remove(oauthJobId(s.id)).catch(() => 0)
    }
  }

  private async reconnectStateOf(workspaceId: string, accountId: string): Promise<OAuthState | null> {
    return this.prisma.oAuthState.findFirst({ where: { workspaceId, purpose: 'account_reconnect', payload: { path: ['accountIds'], array_contains: [accountId] } }, orderBy: { createdAt: 'desc' } })
  }

  /** Consume a reconnect state once none of its accounts is still waiting on it. */
  private async closeReconnectStateIfDone(state: OAuthState) {
    const ids = (asObject(state.payload).accountIds as string[] | undefined) ?? []
    const waiting = await this.prisma.socialAccount.count({ where: { id: { in: ids }, reconnecting: true, deletedAt: null } })
    if (waiting === 0) {
      await this.states.invalidate({ id: state.id })
      await this.queues[QUEUE.oauth].remove(oauthJobId(state.id)).catch(() => 0)
    }
  }

  /** Put reconnecting accounts back to the status they had before (`reauth` if unknown) and record why. */
  private async restore(ids: string[], state: OAuthState | null, reason: OAuthEndReason) {
    const previous = asObject(asObject(state?.payload).previous)
    for (const id of ids) {
      const row = await this.prisma.socialAccount.findUnique({ where: { id } })
      if (!row?.reconnecting || row.status !== 'connecting') continue
      const prev = previous[id]
      const status: ConnectionStatus = prev === 'connected' || prev === 'reauth' || prev === 'disconnected' ? prev : 'reauth'
      await this.prisma.socialAccount.updateMany({
        where: { id, reconnecting: true, status: 'connecting' },
        data: { status, reconnecting: false, providerMeta: { ...asObject(row.providerMeta), reconnectError: reason } as Prisma.InputJsonObject },
      })
    }
  }

  /* ── Completion ──────────────────────────────────────────────────── */

  /** Sandbox `oauth:complete` job: the simulated platform approves (no browser binding — no popup involved). */
  async completeSandbox(stateId: string): Promise<OAuthOutcome> {
    const state = await this.states.consume(stateId, ['account_connect', 'account_reconnect'])
    if (!state?.platform) return { ok: false, reason: 'invalid_state' }
    const platform = state.platform as Platform
    return this.finish(state, () => this.provider(platform).exchange({ code: sandboxAuthCode(state.id), redirectUri: this.redirectUri(platform) }))
  }

  /**
   * #29 live popup callback. The state must be unused, unexpired, bound to this browser (`relay_oauth` cookie) and
   * belong to the signed-in user (REVIEW F6); otherwise nothing changes.
   */
  async completeCallback(platform: Platform, q: { code?: string; state?: string; error?: string }, req: Request, sessionUserId: string | null): Promise<OAuthOutcome> {
    const state = q.state ? await this.states.consume(q.state, ['account_connect', 'account_reconnect'], { req, sessionUserId }) : null
    if (!state) return { ok: false, reason: 'invalid_state' }
    if (state.platform !== platform) return this.fail(state, 'failed')
    if (q.error || !q.code) return this.fail(state, 'denied')
    const code = q.code
    return this.finish(state, () => this.provider(platform).exchange({ code, codeVerifier: state.codeVerifier ?? undefined, redirectUri: this.redirectUri(platform) }))
  }

  private async finish(state: OAuthState, exchange: () => Promise<Exchanged>): Promise<OAuthOutcome> {
    let result: Exchanged
    try {
      result = await exchange()
    } catch (e) {
      this.logger.warn(`OAuth exchange for state ${state.id.slice(0, 8)}… failed: ${(e as Error).message}`)
      return this.fail(state, 'failed')
    }
    return state.purpose === 'account_connect' ? this.fillPending(state, result) : this.applyReconnect(state, result)
  }

  /** Flow ended without connecting: drop the pending row / restore reconnecting accounts, and record the reason. */
  private async fail(state: OAuthState, reason: OAuthEndReason): Promise<OAuthOutcome> {
    const payload = asObject(state.payload)
    if (state.purpose === 'account_connect' && typeof payload.pendingAccountId === 'string' && state.workspaceId) {
      await this.deletePending(payload.pendingAccountId)
      await this.endConnectStates(state.workspaceId, payload.pendingAccountId, reason)
    } else if (state.purpose === 'account_reconnect') {
      await this.restore((payload.accountIds as string[] | undefined) ?? [], state, reason)
      await this.prisma.oAuthState.update({ where: { id: state.id }, data: { consumedAt: state.consumedAt ?? this.clock.now(), payload: { ...payload, error: reason } as Prisma.InputJsonObject } })
    }
    return { ok: false, reason }
  }

  private profileTokens(p: ProviderProfile, fallback: TokenSet): TokenSet {
    return (p as ProfileWithTokens).tokens ?? fallback
  }

  private async fillPending(state: OAuthState, result: Exchanged): Promise<OAuthOutcome> {
    const platform = state.platform as Platform
    const workspaceId = state.workspaceId!
    const pendingId = asObject(state.payload).pendingAccountId as string
    const pending = await this.prisma.socialAccount.findFirst({ where: { id: pendingId, workspaceId, status: 'connecting', reconnecting: false, deletedAt: null } })
    if (!pending) {
      // Cancelled while the user was on the consent screen: give the grant back.
      await this.revokeQuietly(platform, result)
      return { ok: false, reason: 'cancelled' }
    }
    const candidates = result.profiles.filter((p) => (p.meta?.platform ?? platform) === platform)
    if (candidates.length === 0) {
      this.logger.warn(`OAuth connect for ${platform}: login worked but no ${platform} account was returned (${result.profiles.length} other profile(s) found)`)
      return this.fail(state, 'failed')
    }
    const active = await this.prisma.socialAccount.findMany({
      where: { workspaceId, platform, deletedAt: null, id: { not: pendingId }, externalId: { in: candidates.map((c) => c.externalId) } },
      select: { externalId: true },
    })
    const chosen = candidates.find((c) => !active.some((a) => a.externalId === c.externalId))
    if (!chosen) return this.fail(state, 'already_connected')

    const tokenSet = this.profileTokens(chosen, result)
    try {
      const r = await this.prisma.socialAccount.updateMany({
        where: { id: pendingId, status: 'connecting', reconnecting: false, deletedAt: null },
        data: {
          externalId: chosen.externalId,
          name: chosen.name,
          handle: chosen.handle,
          initials: chosen.initials,
          accountType: chosen.accountType,
          audienceCount: chosen.audienceCount,
          profileUrl: chosen.profileUrl || null,
          status: 'connected',
          syncing: false,
          lastSyncedAt: this.clock.now(),
          providerMeta: mergeMeta(pending.providerMeta, chosen.meta),
          scopes: tokenSet.scopes,
          ...this.tokens.seal('social_accounts', pendingId, tokenSet),
        },
      })
      if (!r.count) {
        await this.revokeQuietly(platform, result)
        return { ok: false, reason: 'cancelled' }
      }
    } catch (e) {
      // The partial unique index (workspace, platform, externalId) of active rows caught a concurrent connect.
      if (prismaCode(e) === 'P2002') return this.fail(state, 'already_connected')
      throw e
    }
    return { ok: true, reason: null }
  }

  private async applyReconnect(state: OAuthState, result: Exchanged): Promise<OAuthOutcome> {
    const ids = (asObject(state.payload).accountIds as string[] | undefined) ?? []
    const rows = await this.prisma.socialAccount.findMany({ where: { id: { in: ids }, workspaceId: state.workspaceId ?? undefined, deletedAt: null, reconnecting: true } })
    let ok = rows.length > 0
    for (const row of rows) {
      // Completion must come back with the same platform account (a different login → 409-style mismatch, restored).
      const profile = result.profiles.find((p) => p.externalId === row.externalId)
      if (!profile) {
        await this.restore([row.id], state, 'mismatch')
        ok = false
        continue
      }
      const tokenSet = this.profileTokens(profile, result)
      // `reconnecting` stays set until the paused targets are back, so a client that waits for it to clear sees the
      // whole result; a cancel racing this sees `connected` and is refused.
      const r = await this.prisma.socialAccount.updateMany({
        where: { id: row.id, reconnecting: true, status: 'connecting' },
        data: {
          status: 'connected',
          syncing: false,
          lastSyncedAt: this.clock.now(),
          disconnectedAt: null,
          disconnectedById: null,
          name: profile.name || row.name,
          handle: profile.handle || row.handle,
          initials: profile.initials || row.initials,
          audienceCount: profile.audienceCount ?? row.audienceCount,
          profileUrl: profile.profileUrl || row.profileUrl,
          providerMeta: mergeMeta(row.providerMeta, profile.meta),
          scopes: tokenSet.scopes,
          ...this.tokens.seal('social_accounts', row.id, tokenSet),
        },
      })
      if (!r.count) continue
      try {
        await this.transitions.resumeForAccount(row.id, state.userId)
      } finally {
        await this.prisma.socialAccount.updateMany({ where: { id: row.id, reconnecting: true }, data: { reconnecting: false } })
      }
    }
    if (!ok && rows.length === 0) return { ok: false, reason: 'cancelled' }
    if (!ok) await this.prisma.oAuthState.update({ where: { id: state.id }, data: { payload: { ...asObject(state.payload), error: 'mismatch' } as Prisma.InputJsonObject } })
    return ok ? { ok: true, reason: null } : { ok: false, reason: 'mismatch' }
  }

  private async revokeQuietly(platform: Platform, result: Exchanged) {
    const token = result.refreshToken ?? result.accessToken
    await this.provider(platform)
      .revoke(token)
      .catch((e: unknown) => this.logger.warn(`Revoking an unused ${platform} grant failed: ${(e as Error).message}`))
  }

  /* ── Expiry (oauth-gc, and lazily on reads) ──────────────────────── */

  /**
   * Flows whose state expired unused end as `expired`: pending rows are removed, reconnecting accounts restored.
   * With `purge`, states more than a day past expiry are deleted (every purpose — sign-in and Drive states too).
   */
  async expireStale(workspaceId?: string, purge = false): Promise<number> {
    const now = this.clock.now()
    const stale = await this.prisma.oAuthState.findMany({
      where: { ...(workspaceId ? { workspaceId } : {}), purpose: { in: ['account_connect', 'account_reconnect'] }, consumedAt: null, expiresAt: { lte: now } },
    })
    let ended = 0
    for (const s of stale) {
      const claimed = await this.prisma.oAuthState.updateMany({ where: { id: s.id, consumedAt: null }, data: { consumedAt: now } })
      if (!claimed.count) continue
      await this.fail({ ...s, consumedAt: now }, 'expired')
      ended++
    }
    if (purge) await this.prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - STATE_RETENTION_MS) } } })
    return ended
  }
}
