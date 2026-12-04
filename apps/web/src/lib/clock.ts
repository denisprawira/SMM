import type { ClockInfo } from '@smm/shared'

/**
 * The server clock (sandbox pins it to Fri Nov 21 2025, 10:40 AM New York). Set from `session.clock`; every
 * "now"/"today" in the app reads `appNow()` / `appToday()` so the UI agrees with server-computed strings.
 * Before the session loads it falls back to the browser clock.
 */
let info: ClockInfo | null = null
let weekStart: 'monday' | 'sunday' | 'saturday' = 'monday'
let receivedAt = 0

export function setServerClock(next: ClockInfo) {
  info = next
  receivedAt = Date.now()
}

export function setWorkspaceWeekStart(next: string) {
  if (next === 'monday' || next === 'sunday' || next === 'saturday') weekStart = next
}

export const workspaceWeekStart = () => weekStart

/** Epoch ms "now" (a frozen clock never advances; offset/system clocks advance with real time). */
export function appNow(): number {
  if (!info) return Date.now()
  return info.frozen ? info.nowMs : info.nowMs + (Date.now() - receivedAt)
}

export const appNowDate = () => new Date(appNow())

/** Workspace time zone (falls back to the browser zone). */
export function workspaceTimeZone(): string {
  return info?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** `YYYY-MM-DD` today in the workspace zone. */
export function appToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: workspaceTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(appNow())
  return parts
}

export const serverClock = () => info
