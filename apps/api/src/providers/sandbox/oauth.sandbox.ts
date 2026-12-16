import type { Platform } from '@smm/shared'
import { ProviderError } from '../provider-errors.js'
import type { AccountType, OAuthProvider, ProviderDeps, ProviderProfile, RegistryOAuthProviderId, TokenSet } from '../provider.types.js'
import { SandboxScenarioService } from './scenario.js'

/** A profile that carries its own tokens (one consent → several accounts with different tokens, e.g. Meta Pages). */
export type ProfileWithTokens = ProviderProfile & { tokens?: TokenSet }

type PoolIdentity = { name: string; handle: string; initials: string; accountType: AccountType; audienceCount: number }

/**
 * Accounts the simulated OAuth popup "signs in" as, per platform — ported verbatim from the web mock
 * (`features/accounts/api.ts` OAUTH_POOL). The first identity whose handle is not on the platform yet wins.
 */
export const OAUTH_POOL: Record<Platform, PoolIdentity[]> = {
  tiktok: [
    { name: 'Northwind Shop', handle: '@northwind.shop', initials: 'SH', accountType: 'Business', audienceCount: 12_400 },
    { name: 'Northwind Outlet', handle: '@northwind.outlet', initials: 'NO', accountType: 'Business', audienceCount: 6_800 },
  ],
  instagram: [
    { name: 'Northwind Lookbook', handle: '@northwind.lookbook', initials: 'LB', accountType: 'Creator', audienceCount: 8_200 },
    { name: 'Northwind Outlet', handle: '@northwind.outlet', initials: 'NO', accountType: 'Business', audienceCount: 5_600 },
  ],
  facebook: [
    { name: 'Northwind Shop', handle: 'facebook.com/northwindshop', initials: 'SH', accountType: 'Page', audienceCount: 15_300 },
    { name: 'Lena Ortiz', handle: 'facebook.com/lenamakes', initials: 'LO', accountType: 'Page', audienceCount: 3_100 },
  ],
  youtube: [
    { name: 'Lena Ortiz', handle: '@lenamakes', initials: 'LO', accountType: 'Channel', audienceCount: 21_700 },
    { name: 'Northwind Shorts', handle: '@northwind-shorts', initials: 'NS', accountType: 'Brand channel', audienceCount: 4_400 },
  ],
}

/**
 * Next identity for a new sandbox connection (mock `pickOAuthIdentity`): the first pool entry whose handle is not
 * taken by an account of that platform; when the pool is exhausted, the first entry with a numeric suffix
 * (`Northwind Lookbook 3`, `@northwind.lookbook3`) and no audience yet.
 */
export function pickSandboxIdentity(platform: Platform, takenHandles: Iterable<string>): PoolIdentity {
  const taken = new Set(takenHandles)
  const free = OAUTH_POOL[platform].find((p) => !taken.has(p.handle))
  if (free) return free
  const base = OAUTH_POOL[platform][0]!
  const n = taken.size + 1
  return { ...base, name: `${base.name} ${n}`, handle: `${base.handle}${n}`, audienceCount: 0 }
}

/** Audience the platform reports once a pooled identity connects (0 for suffixed identities, like the mock). */
export const sandboxAudience = (platform: Platform, handle: string) => OAUTH_POOL[platform].find((p) => p.handle === handle)?.audienceCount ?? 0

/** Stable fake platform id of a pooled identity. */
export const sandboxExternalId = (platform: Platform, handle: string) => `sbx_${platform}_${handle.replace(/^@/, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`

export function sandboxProfileUrl(platform: Platform, handle: string): string | null {
  if (!handle) return null
  switch (platform) {
    case 'tiktok':
      return `https://www.tiktok.com/${handle}`
    case 'instagram':
      return `https://www.instagram.com/${handle.replace(/^@/, '')}/`
    case 'facebook':
      return `https://www.${handle}`
    case 'youtube':
      return `https://www.youtube.com/${handle}`
  }
}

/** Authorization "code" the sandbox completion job hands to `exchange()`: the OAuth state id. */
export const sandboxAuthCode = (stateId: string) => `sbx.${stateId}`
const SANDBOX_TOKEN_TTL_MS = 60 * 86_400_000
const REFRESH_PREFIX = 'sandbox-refresh-'

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/**
 * Sandbox OAuth (DESIGN §6.3): no consent screen (`authorizeUrl → null`). The accounts module completes connections
 * with a delayed `oauth:complete` job that calls `exchange({ code: sandboxAuthCode(stateId) })`; the "platform"
 * answers with the pending row's pooled identity (connect) or the stored identities (reconnect) and fresh fake tokens
 * (`sandbox-access-<rowId>`, valid 60 days). `refresh` fails with ERR_REAUTH_REQUIRED for accounts flagged
 * `tokenRefreshFails`; `revoke` is a no-op.
 */
export class SandboxOAuthProvider implements OAuthProvider {
  constructor(
    readonly id: RegistryOAuthProviderId,
    protected readonly deps: ProviderDeps,
  ) {}

  authorizeUrl(): string | null {
    return null
  }

  async exchange(a: { code: string }): Promise<TokenSet & { profiles: ProviderProfile[] }> {
    const expiresAt = new Date(this.deps.clock.nowMs() + SANDBOX_TOKEN_TTL_MS)
    const tokensFor = (rowId: string): TokenSet => ({ accessToken: `sandbox-access-${rowId}`, refreshToken: `${REFRESH_PREFIX}${rowId}`, expiresAt, scopes: [] })
    const stateId = a.code.startsWith('sbx.') ? a.code.slice(4) : null
    const state = stateId ? await this.deps.prisma.oAuthState.findUnique({ where: { id: stateId } }) : null
    const payload = asObject(state?.payload)
    const generic = { ...tokensFor(state?.workspaceId ?? 'sandbox'), profiles: [] as ProviderProfile[] }
    if (!state?.workspaceId) return generic

    if (state.purpose === 'account_connect' && typeof payload.pendingAccountId === 'string') {
      const pending = await this.deps.prisma.socialAccount.findFirst({ where: { id: payload.pendingAccountId, workspaceId: state.workspaceId, deletedAt: null } })
      if (!pending) throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: 'The connection was cancelled' })
      const platform = pending.platform as Platform
      const profile: ProfileWithTokens = {
        externalId: sandboxExternalId(platform, pending.handle),
        name: pending.name,
        handle: pending.handle,
        initials: pending.initials,
        accountType: pending.accountType as AccountType,
        audienceCount: sandboxAudience(platform, pending.handle),
        profileUrl: sandboxProfileUrl(platform, pending.handle) ?? '',
        meta: { platform },
        tokens: tokensFor(pending.id),
      }
      return { ...tokensFor(pending.id), profiles: [profile] }
    }

    if (state.purpose === 'account_reconnect' && Array.isArray(payload.accountIds)) {
      const ids = payload.accountIds.filter((x): x is string => typeof x === 'string')
      const rows = await this.deps.prisma.socialAccount.findMany({ where: { id: { in: ids }, workspaceId: state.workspaceId, deletedAt: null } })
      const profiles = rows.map(
        (r): ProfileWithTokens => ({
          externalId: r.externalId ?? `sbx_${r.id}`,
          name: r.name,
          handle: r.handle,
          initials: r.initials,
          accountType: r.accountType as AccountType,
          audienceCount: r.audienceCount,
          profileUrl: r.profileUrl ?? '',
          meta: { platform: r.platform },
          tokens: tokensFor(r.id),
        }),
      )
      return { ...tokensFor(rows[0]?.id ?? state.workspaceId), profiles }
    }
    return generic
  }

  async refresh(refreshToken: string): Promise<TokenSet> {
    const rowId = refreshToken.startsWith(REFRESH_PREFIX) ? refreshToken.slice(REFRESH_PREFIX.length) : null
    if (rowId) {
      const acc = await this.deps.prisma.socialAccount.findUnique({ where: { id: rowId }, select: { providerMeta: true } })
      if (acc && SandboxScenarioService.accountFlags(acc.providerMeta).tokenRefreshFails) {
        throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 401, 'The platform needs the user to sign in again')
      }
    }
    const id = rowId ?? 'sandbox'
    return { accessToken: `sandbox-access-${id}`, refreshToken: `${REFRESH_PREFIX}${id}`, expiresAt: new Date(this.deps.clock.nowMs() + SANDBOX_TOKEN_TTL_MS), scopes: [] }
  }

  async revoke(): Promise<void> {}
}
