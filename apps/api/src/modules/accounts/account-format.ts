import { firstNameOf, compactCount, formatMonthDayIn, PLATFORM_LABEL, type Platform } from '@smm/shared'
import { OAuthEndReasonSchema, type AccountType, type SocialAccount } from '@smm/shared/accounts'
import type { ConnectionStatus } from '../../generated/prisma/client.js'

/** The columns `toAccountDto` reads (a `social_accounts` row plus the name of whoever disconnected it). */
export type AccountRow = {
  id: string
  platform: Platform
  name: string
  handle: string
  initials: string
  accountType: string
  status: ConnectionStatus
  reconnecting: boolean
  syncing: boolean
  audienceCount: number | null
  audienceTz: string
  profileUrl: string | null
  lastSyncedAt: Date | null
  tokenExpiresAt: Date | null
  disconnectedAt: Date | null
  providerMeta: unknown
  disconnectedBy?: { name: string } | null
}

export type FormatContext = { now: Date; timeZone: string }

const DAY_MS = 86_400_000

/**
 * "Last sync" (DESIGN §5.3 Accounts): connecting → `Waiting for TikTok approval…`; syncing → `Syncing…`;
 * disconnected → `Disconnected by Maya · Nov 2`; reauth → `Token expires in 2 days` / `Token expired Nov 18`;
 * connected → `Synced just now` · `Synced 4 min ago` · `Synced 3h ago` · `Synced Nov 18` (dates in the workspace zone).
 */
export function lastSyncLabel(a: AccountRow, { now, timeZone }: FormatContext): string {
  if (a.status === 'connecting') return `Waiting for ${PLATFORM_LABEL[a.platform]} approval…`
  if (a.syncing) return 'Syncing…'
  if (a.status === 'disconnected') {
    const by = a.disconnectedBy ? `Disconnected by ${firstNameOf(a.disconnectedBy.name)}` : 'Disconnected'
    return a.disconnectedAt ? `${by} · ${formatMonthDayIn(a.disconnectedAt, timeZone)}` : by
  }
  if (a.status === 'reauth') {
    if (!a.tokenExpiresAt) return 'Token expired'
    const left = a.tokenExpiresAt.getTime() - now.getTime()
    if (left <= 0) return `Token expired ${formatMonthDayIn(a.tokenExpiresAt, timeZone)}`
    const days = Math.ceil(left / DAY_MS)
    return `Token expires in ${days} ${days === 1 ? 'day' : 'days'}`
  }
  if (!a.lastSyncedAt) return '—'
  const mins = Math.floor((now.getTime() - a.lastSyncedAt.getTime()) / 60_000)
  if (mins < 1) return 'Synced just now'
  if (mins < 60) return `Synced ${mins} min ago`
  if (mins < 24 * 60) return `Synced ${Math.floor(mins / 60)}h ago`
  return `Synced ${formatMonthDayIn(a.lastSyncedAt, timeZone)}`
}

/** "182K followers" · "58.9K subscribers" (YouTube) · "—" while the audience is unknown (pending connection). */
export function audienceLabel(a: Pick<AccountRow, 'platform' | 'audienceCount'>): string {
  if (a.audienceCount === null) return '—'
  return `${compactCount(a.audienceCount)} ${a.platform === 'youtube' ? 'subscribers' : 'followers'}`
}

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** `providerMeta.reconnectError`, when it is a known reason. */
export function reconnectErrorOf(providerMeta: unknown) {
  const r = OAuthEndReasonSchema.safeParse(asObject(providerMeta).reconnectError)
  return r.success ? r.data : undefined
}

/** Row → `SocialAccount` DTO (the web's shape + `audienceTz`, `profileUrl`, `hasTargets`, `reconnectError`). */
export function toAccountDto(a: AccountRow, hasTargets: boolean, ctx: FormatContext): SocialAccount {
  const reconnectError = reconnectErrorOf(a.providerMeta)
  return {
    id: a.id,
    platform: a.platform,
    name: a.name,
    handle: a.handle,
    initials: a.initials,
    status: a.status,
    accountType: a.accountType as AccountType,
    lastSync: lastSyncLabel(a, ctx),
    lastSyncWarning: a.status === 'reauth',
    audience: audienceLabel(a),
    reconnecting: a.reconnecting,
    syncing: a.syncing,
    audienceTz: a.audienceTz,
    profileUrl: a.profileUrl,
    hasTargets,
    ...(reconnectError ? { reconnectError } : {}),
  }
}
