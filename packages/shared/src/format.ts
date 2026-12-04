/** Formatters used by both the api (server-built strings) and the web. All en-US. */

/** Metric/post counts: 1.28M · 842K · 64.2K · 5.9K · 612. */
export function compactCount(n: number) {
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 99_950) return `${Math.round(n / 1000)}K`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return String(Math.round(n))
}

/** "just now" · "4 min ago" · "3h ago" · "2 days ago". */
export function relativeTime(ts: number, now: number) {
  const mins = Math.floor((now - ts) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days} ${days === 1 ? 'day' : 'days'} ago`
}

/** 42 → "0:42", 768 → "12:48", 3725 → "62:05" (minutes:seconds, as Drive/Monitoring show it). */
export function formatDuration(sec: number) {
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/** Minutes after midnight → "6:00 PM" (wraps around midnight). */
export function minutesLabel(minutes: number) {
  const m = ((minutes % 1440) + 1440) % 1440
  const h = Math.floor(m / 60)
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

/** 1080×1920 → "9:16" */
export function aspectLabel(width: number, height: number) {
  if (!width || !height) return ''
  const d = gcd(width, height)
  return `${width / d}:${height / d}`
}

export const round1 = (n: number) => Math.round(n * 10) / 10
export const round2 = (n: number) => Math.round(n * 100) / 100

const fmt = (instant: Date, tz: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }).format(instant)

/** "4:30 PM" */
export const formatTimeIn = (instant: Date, tz: string) => fmt(instant, tz, { hour: 'numeric', minute: '2-digit' })
/** "Nov 18" */
export const formatMonthDayIn = (instant: Date, tz: string) => fmt(instant, tz, { month: 'short', day: 'numeric' })
/** "Sep 12, 2025" */
export const formatLongDateIn = (instant: Date, tz: string) => fmt(instant, tz, { month: 'short', day: 'numeric', year: 'numeric' })
/** "Sun" */
export const formatWeekdayIn = (instant: Date, tz: string) => fmt(instant, tz, { weekday: 'short' })
/** "Nov 18, 4:12 PM" */
export const formatMonthDayTimeIn = (instant: Date, tz: string) => `${formatMonthDayIn(instant, tz)}, ${formatTimeIn(instant, tz)}`

/** "1 day" / "3 days" */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
