/**
 * Wall-clock ↔ instant helpers shared by api and web. Pure `Intl` (no library), ported verbatim from the
 * create-post mock so both sides produce byte-identical results.
 */

function tzOffsetMinutes(instant: Date, tz: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant)
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
  return (asUtc - instant.getTime()) / 60_000
}

/** Wall-clock date (`YYYY-MM-DD`) + minutes after midnight in `tz` → absolute instant (DST-safe). */
export function zonedInstant(date: string, minutes: number, tz: string) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60)
  const first = guess - tzOffsetMinutes(new Date(guess), tz) * 60_000
  return new Date(guess - tzOffsetMinutes(new Date(first), tz) * 60_000)
}

const partsIn = (instant: Date, tz: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(instant)
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '00'
  return { y: get('year'), m: get('month'), d: get('day'), h: String(Number(get('hour')) % 24).padStart(2, '0'), min: get('minute') }
}

/** Instant → `YYYY-MM-DD` in `tz`. */
export function dateInZone(instant: Date, tz: string) {
  const p = partsIn(instant, tz)
  return `${p.y}-${p.m}-${p.d}`
}

/** Instant → minutes after midnight in `tz`. */
export function minutesInZone(instant: Date, tz: string) {
  const p = partsIn(instant, tz)
  return Number(p.h) * 60 + Number(p.min)
}

/** Instant → wall clock `YYYY-MM-DDTHH:mm` in `tz` (Calendar target `at`). */
export function wallClock(instant: Date, tz: string) {
  const p = partsIn(instant, tz)
  return `${p.y}-${p.m}-${p.d}T${p.h}:${p.min}`
}

export const WALL_CLOCK_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/

/** `YYYY-MM-DDTHH:mm` in `tz` → instant; `null` when malformed. */
export function wallClockInstant(at: string, tz: string): Date | null {
  const m = WALL_CLOCK_RE.exec(at)
  if (!m) return null
  const hours = Number(m[2])
  const mins = Number(m[3])
  if (hours > 23 || mins > 59) return null
  return zonedInstant(m[1]!, hours * 60 + mins, tz)
}

/** `YYYY-MM-DD` + n days (calendar arithmetic, no zone). */
export function addDaysIso(date: string, n: number) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** Whole days from `a` to `b` (`YYYY-MM-DD`). */
export function daysBetweenIso(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
}

/**
 * Every time zone Relay knows (superset of the Settings, Calendar and Create-post pickers). Pickers show their own
 * subsets so the UI is unchanged; the server accepts any catalog zone (REVIEW F13). `short` is the standard-time
 * abbreviation the pickers print.
 */
export const TIME_ZONE_CATALOG = [
  { iana: 'America/New_York', short: 'EST', utc: 'UTC−5' },
  { iana: 'America/Chicago', short: 'CST', utc: 'UTC−6' },
  { iana: 'America/Denver', short: 'MST', utc: 'UTC−7' },
  { iana: 'America/Los_Angeles', short: 'PST', utc: 'UTC−8' },
  { iana: 'Europe/London', short: 'GMT', utc: 'UTC+0' },
  { iana: 'Europe/Berlin', short: 'CET', utc: 'UTC+1' },
  { iana: 'Asia/Jakarta', short: 'WIB', utc: 'UTC+7' },
  { iana: 'Asia/Makassar', short: 'WITA', utc: 'UTC+8' },
  { iana: 'Asia/Jayapura', short: 'WIT', utc: 'UTC+9' },
  { iana: 'Asia/Singapore', short: 'SGT', utc: 'UTC+8' },
  { iana: 'Australia/Sydney', short: 'AEDT', utc: 'UTC+11' },
  { iana: 'UTC', short: 'UTC', utc: 'UTC+0' },
] as const
export type CatalogTimeZone = (typeof TIME_ZONE_CATALOG)[number]['iana']
export const isCatalogTimeZone = (v: unknown): v is CatalogTimeZone => TIME_ZONE_CATALOG.some((z) => z.iana === v)

/** "America/New_York (EST)" · "UTC" — the Calendar / Create-post label style. */
export const zoneLabel = (iana: string) => {
  const z = TIME_ZONE_CATALOG.find((t) => t.iana === iana)
  return !z || z.iana === 'UTC' ? iana : `${z.iana} (${z.short})`
}

/** The Calendar picker's subset (UI unchanged). Labels follow `zoneLabel`. */
export const CALENDAR_TIMEZONES = (['America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Asia/Jakarta', 'UTC'] as const).map((iana) => ({
  iana,
  label: zoneLabel(iana),
}))

/** IANA → Calendar label (`CalendarPost.timezone`); any catalog zone gets a label, unknown zones are returned as-is. */
export const calendarTzLabel = (iana: string) => zoneLabel(iana)

/** Label or IANA id of any catalog zone → IANA id; `null` when unknown. Reschedule accepts every catalog zone. */
export const calendarTzIana = (value: string) => TIME_ZONE_CATALOG.find((t) => t.iana === value || zoneLabel(t.iana) === value)?.iana ?? null
