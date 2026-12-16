import { zonedInstant } from '@smm/shared'

/** The Figma "now": Fri Nov 21 2025, 10:40 AM America/New_York. */
export const SEED_NOW = new Date('2025-11-21T15:40:00.000Z')
export const SEED_TZ = 'America/New_York'

export const minutesAgo = (now: Date, n: number) => new Date(now.getTime() - n * 60_000)
export const hoursAgo = (now: Date, n: number) => minutesAgo(now, n * 60)
export const daysFromNow = (now: Date, n: number) => new Date(now.getTime() + n * 86_400_000)

/** `('2025-11-19', 9 * 60)` → instant of 9:00 AM New York that day. */
export const nyInstant = (date: string, minutes: number) => zonedInstant(date, minutes, SEED_TZ)

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Display string "Nov 18, 4:12 PM" (New York, given year) → instant. */
export function parseNyDisplay(display: string, year = 2025): Date {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{1,2}):(\d{2}) (AM|PM)$/.exec(display.trim())
  if (!m) throw new Error(`Unparseable display time "${display}"`)
  const month = MONTHS.indexOf(m[1]!) + 1
  const h12 = Number(m[3]) % 12
  const minutes = (h12 + (m[5] === 'PM' ? 12 : 0)) * 60 + Number(m[4])
  return nyInstant(`${year}-${String(month).padStart(2, '0')}-${String(Number(m[2])).padStart(2, '0')}`, minutes)
}

/** `YYYY-MM-DD` → UTC midnight Date (Prisma `@db.Date` columns). */
export const isoDate = (date: string) => new Date(`${date}T00:00:00.000Z`)
