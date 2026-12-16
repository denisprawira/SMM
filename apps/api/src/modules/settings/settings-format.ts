import { addDaysIso, dateInZone, formatMonthDayIn, PLATFORMS, plural, type ConnectionStatus, type Platform } from '@smm/shared'
import { PLATFORM_INTEGRATION_COPY, type PlatformHealth, type PlatformIntegration } from '@smm/shared/settings'

/** Pure formatters behind the Settings responses (DESIGN §5.3 "Settings"); unit-tested against a fixed clock. */

const HOUR_MS = 3_600_000

/**
 * Team table "Last active": `Now` (< 5 min) · `Nh ago` (same day, at least 1h) · `Yesterday` · `MMM d`, all in the
 * workspace time zone. A member who never signed in shows `—`.
 */
export function lastActiveLabel(lastActiveAt: Date | null, now: Date, tz: string): string {
  if (!lastActiveAt) return '—'
  const ago = now.getTime() - lastActiveAt.getTime()
  if (ago < 5 * 60_000) return 'Now'
  const day = dateInZone(lastActiveAt, tz)
  const today = dateInZone(now, tz)
  if (day === today) return `${Math.max(1, Math.floor(ago / HOUR_MS))}h ago`
  if (day === addDaysIso(today, -1)) return 'Yesterday'
  return formatMonthDayIn(lastActiveAt, tz)
}

/** Invite row "Invited by Maya · Nov 20" date part: `Today` or `MMM d` (workspace time zone). */
export function inviteOnLabel(invitedAt: Date, now: Date, tz: string): string {
  return dateInZone(invitedAt, tz) === dateInZone(now, tz) ? 'Today' : formatMonthDayIn(invitedAt, tz)
}

/** Invite avatar initials, as the mock: `alex@agency.io` → `AL`. */
export const inviteInitials = (email: string) => email.slice(0, 2).toUpperCase()

/**
 * Accounts a member may publish to: owner/admin and `accessAll` → `all`; otherwise the restricted ids that still exist
 * (removed accounts no longer count).
 */
export function accessValue(a: { role: string; accessAll: boolean; accessAccountIds: readonly string[] }, existing: ReadonlySet<string>): 'all' | number {
  if (a.role === 'owner' || a.role === 'admin' || a.accessAll) return 'all'
  return new Set(a.accessAccountIds.filter((id) => existing.has(id))).size
}

/** "2 accounts · 1 connecting" · "3 accounts · 1 needs reauth" · "2 channels · 1 disconnected". */
export function platformSummary(platform: Platform, statuses: readonly ConnectionStatus[]): string {
  const [one, many] = PLATFORM_INTEGRATION_COPY[platform].noun
  const count = (s: ConnectionStatus) => statuses.filter((x) => x === s).length
  let summary = plural(statuses.length, one, many)
  if (count('connecting')) summary += ` · ${count('connecting')} connecting`
  if (count('reauth')) summary += ` · ${count('reauth')} needs reauth`
  if (count('disconnected')) summary += ` · ${count('disconnected')} disconnected`
  return summary
}

/** Settings › Social platforms rows, Figma order (TikTok, Instagram, Facebook, YouTube). */
export function platformIntegrations(
  accounts: readonly { platform: Platform; status: ConnectionStatus }[],
  health: ReadonlyMap<Platform, { health: PlatformHealth; label: string }>,
): PlatformIntegration[] {
  return PLATFORMS.map((platform) => {
    const statuses = accounts.filter((a) => a.platform === platform).map((a) => a.status)
    const copy = PLATFORM_INTEGRATION_COPY[platform]
    const h = health.get(platform)
    return {
      platform,
      api: copy.api,
      summary: platformSummary(platform, statuses),
      permissions: copy.permissions,
      reauth: statuses.filter((s) => s === 'reauth').length,
      health: h?.health ?? 'operational',
      healthLabel: h?.label ?? 'Operational',
    }
  })
}

/** "My Drive / Northwind / Content 2025" — names root → folder through the Drive index (`parentDriveId` links). */
export function folderPath(folderId: string, folders: readonly { driveId: string; name: string; parentDriveId: string | null }[]): string | null {
  const byId = new Map(folders.map((f) => [f.driveId, f]))
  const names: string[] = []
  const seen = new Set<string>()
  let current = byId.get(folderId)
  if (!current) return null
  while (current && !seen.has(current.driveId)) {
    seen.add(current.driveId)
    names.unshift(current.name)
    current = current.parentDriveId ? byId.get(current.parentDriveId) : undefined
  }
  return names.join(' / ')
}

/** `alex.kim@agency.io` → `Alex Kim` (placeholder name until the person signs in with Google). */
export function nameFromEmail(email: string) {
  const local = email.split('@')[0] ?? email
  const words = local.split(/[._+-]+/).filter(Boolean)
  return words.length ? words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : email
}
