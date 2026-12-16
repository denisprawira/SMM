import { z } from 'zod'
import { IdSchema, PLATFORM_LABEL, PlatformSchema, PublishStatusSchema, type PublishStatus } from './primitives.ts'
import type { JobPost, JobTarget } from './publishing.ts'
import { addDaysIso, dateInZone, minutesInZone } from './time.ts'

/**
 * Post Monitoring contracts (DESIGN §5.2 #43–#49, §5.3 Monitoring). The list/detail DTOs themselves live in the
 * foundation's `publishing.ts` (shared with Calendar / Overview) and are re-exported here.
 */
export {
  IdsBodySchema,
  type IdsBody,
} from './primitives.ts'
export {
  JobDetailSchema,
  JobPostSchema,
  JobsPageSchema,
  JobTargetSchema,
  OutcomeSchema,
  StatusCountsSchema,
  type JobDetail,
  type JobPost,
  type JobsPage,
  type JobTarget,
  type Outcome,
  type StatusCounts,
} from './publishing.ts'
export { JobErrorSchema, type JobError, type JobRemedy } from './job-errors.ts'

/* ── Constants ─────────────────────────────────────────────────────── */

/** Status tabs, in Figma order (`undefined` = "All targets"). */
export const MONITORING_STATUS_TABS = ['scheduled', 'processing', 'published', 'failed', 'cancelled', 'draft'] as const satisfies readonly PublishStatus[]

export const STATUS_LABEL: Record<PublishStatus, string> = {
  scheduled: 'Scheduled',
  processing: 'Processing',
  published: 'Published',
  failed: 'Failed',
  cancelled: 'Cancelled',
  draft: 'Draft',
}

/** Grouped view: posts per page (each with all of its targets). Flat view: targets per page. */
export const MONITORING_PAGE_SIZE = { posts: 8, targets: 16 } as const

export const MONITORING_CSV_FILENAME = 'relay-post-monitoring.csv'
export const MONITORING_CSV_COLUMNS = ['Job ID', 'Post', 'Drive file', 'Platform', 'Account', 'Scheduled', 'Published at', 'Status', 'Error'] as const

/* ── Date ranges ───────────────────────────────────────────────────── */

const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** `nov-2025`-style month keys, plus the rolling windows. */
export const MONTH_RANGE_RE = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)-(\d{4})$/
export const ROLLING_RANGES = ['last-7', 'next-7'] as const
export const MonitoringRangeSchema = z.union([z.enum(ROLLING_RANGES), z.string().regex(MONTH_RANGE_RE, 'Unknown date range')])
export type MonitoringRange = z.infer<typeof MonitoringRangeSchema>

/** Month key of a `YYYY-MM-DD` date: `'2025-11-21'` → `'nov-2025'`. */
export const monthRangeKey = (date: string) => `${MONTH_KEYS[Number(date.slice(5, 7)) - 1]}-${date.slice(0, 4)}`

/**
 * Range key → workspace-zone dates `[fromDate, toDate)` (`YYYY-MM-DD`, end exclusive), and whether posts with no
 * schedule at all (unscheduled drafts) belong to it. Month ranges = the calendar month; `last-7` = today−6 … today;
 * `next-7` = today … today+6. Unscheduled drafts appear in the month range that contains `today` only (the mock showed
 * them under "Nov 1 – Nov 30, 2025" and not under October).
 */
export function resolveMonitoringRange(range: MonitoringRange, today: string): { fromDate: string; toDate: string; includeUnscheduled: boolean } {
  if (range === 'last-7') return { fromDate: addDaysIso(today, -6), toDate: addDaysIso(today, 1), includeUnscheduled: false }
  if (range === 'next-7') return { fromDate: today, toDate: addDaysIso(today, 7), includeUnscheduled: false }
  const m = MONTH_RANGE_RE.exec(range)
  if (!m) throw new Error(`Unknown date range "${range}"`)
  const month = MONTH_KEYS.indexOf(m[1] as (typeof MONTH_KEYS)[number]) + 1
  const fromDate = `${m[2]}-${String(month).padStart(2, '0')}-01`
  const next = month === 12 ? `${Number(m[2]) + 1}-01-01` : `${m[2]}-${String(month + 1).padStart(2, '0')}-01`
  return { fromDate, toDate: next, includeUnscheduled: today >= fromDate && today < next }
}

/* ── Requests ──────────────────────────────────────────────────────── */

const PageSchema = z.union([z.number().int(), z.string().regex(/^-?\d{1,9}$/, 'Page must be a whole number').transform(Number)])
const GroupedSchema = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')])
/** Longest accepted search text (the web clamps to it, so a long paste never errors). */
export const MONITORING_SEARCH_MAX = 200
const SearchSchema = z
  .string()
  .max(MONITORING_SEARCH_MAX, 'Search is too long')
  .transform((v) => v.trim() || undefined)

/** Filters shared by the list (#43) and the CSV export (#48). Query-string values arrive as strings. */
export const MonitoringFiltersSchema = z.object({
  status: PublishStatusSchema.optional(),
  platform: PlatformSchema.optional(),
  /** Social account id (`acc_*`). Unknown ids simply match nothing. */
  account: IdSchema.optional(),
  /** Default: the month that contains today (workspace zone). */
  range: MonitoringRangeSchema.optional(),
  /** Case-insensitive substring of the post title or its first media file name. */
  q: SearchSchema.optional(),
})
export type MonitoringFilters = z.infer<typeof MonitoringFiltersSchema>

/** `GET /api/monitoring/jobs` — `page` is clamped to `[1, pageCount]`; `grouped` defaults to true. */
export const MonitoringQuerySchema = MonitoringFiltersSchema.extend({
  page: PageSchema.optional(),
  grouped: GroupedSchema.optional(),
})
export type MonitoringQuery = z.infer<typeof MonitoringQuerySchema>

/** `GET /api/monitoring/jobs/export` — the list filters, no pagination (extra keys are ignored). */
export const MonitoringExportQuerySchema = MonitoringFiltersSchema
export type MonitoringExportQuery = MonitoringFilters

/** `GET /api/monitoring/jobs/failed-count` (the web unwraps it to a number). */
export const FailedCountSchema = z.object({ count: z.number().int().nonnegative() })
export type FailedCount = z.infer<typeof FailedCountSchema>

/* ── Labels (server CSV + web table/drawer produce the same strings) ─── */

/** Seconds after midnight → "9:00 AM" / "8:59:30 AM" (ported verbatim from the monitoring mock). */
export function formatClock(totalSeconds: number, withSeconds = false) {
  const h = Math.floor(totalSeconds / 3600) % 24
  const m = Math.floor(totalSeconds / 60) % 60
  const s = totalSeconds % 60
  const h12 = h % 12 || 12
  return `${h12}:${String(m).padStart(2, '0')}${withSeconds ? `:${String(s).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`
}

/** Instant → "Nov 19" in `tz` (no `Intl` time formatting, so every runtime prints the same bytes). */
export function monthDayIn(instant: Date, tz: string) {
  const d = dateInZone(instant, tz)
  return `${MONTH_SHORT[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`
}

/** Instant → seconds after midnight in `tz`. */
export const secondsInZone = (instant: Date, tz: string) => minutesInZone(instant, tz) * 60 + instant.getUTCSeconds()

/** "Today" when the instant falls on `today` (workspace zone), else "Nov 19". */
export const dayLabelIn = (instant: Date, tz: string, today: string) => (dateInZone(instant, tz) === today ? 'Today' : monthDayIn(instant, tz))

/** ISO schedule → "Nov 19, 9:00 AM" · "Today, 12:30 PM" · "Not scheduled" (`sep` ' · ' gives the mobile form). */
export function scheduledLabelAt(iso: string | null | undefined, tz: string, today: string, sep = ', ') {
  if (!iso) return 'Not scheduled'
  const at = new Date(iso)
  return `${dayLabelIn(at, tz, today)}${sep}${formatClock(minutesInZone(at, tz) * 60)}`
}

/** ISO publish instant → "Nov 19, 9:01 AM" / "Today, 9:01 AM"; null when absent. */
export function publishedLabelAt(iso: string | null | undefined, tz: string, today: string) {
  return iso ? scheduledLabelAt(iso, tz, today) : null
}

/* ── Job timeline (drawer) ─────────────────────────────────────────── */

export type TimelineEvent = { title: string; meta: string; tone: 'done' | 'info' | 'success' | 'danger' }

/**
 * Per-target job timeline for the drawer — the mock's `buildTimeline`, driven by the ISO schedule / publish instants
 * in the workspace zone instead of `day`/`minutes` (identical strings for the seed).
 */
export function buildTimeline(post: JobPost, target: JobTarget, tz: string, today: string): TimelineEvent[] {
  const platform = PLATFORM_LABEL[target.platform]
  const created: TimelineEvent = { title: 'Created', meta: `${post.createdAt} · ${post.createdBy}`, tone: 'done' }
  if (!post.scheduledAt) return [created, { title: 'Not scheduled yet', meta: 'Draft — pick a time to publish', tone: 'done' }]
  if (target.status === 'scheduled') return [created, { title: `Scheduled for ${scheduledLabelAt(post.scheduledAt, tz, today)}`, meta: `Media streams from Google Drive at publish time`, tone: 'done' }]
  if (target.status === 'cancelled' && target.cancelledFrom === 'scheduled') return [created, { title: 'Cancelled', meta: `Just now · ${post.createdBy}`, tone: 'done' }]

  const base = Date.parse(post.scheduledAt)
  const at = (offsetSec: number) => new Date(base + offsetSec * 1000)
  const clock = (instant: Date) => formatClock(secondsInZone(instant, tz), true)
  const run: TimelineEvent[] = [
    created,
    { title: 'Queued', meta: `${monthDayIn(at(-30), tz)}, ${clock(at(-30))}`, tone: 'done' },
    { title: 'Fetched file from Google Drive', meta: `${clock(at(2))} · streamed, not stored`, tone: 'done' },
    { title: `Uploading to ${platform}`, meta: clock(at(20)), tone: 'info' },
  ]
  if (target.status === 'published') {
    const publishedAt = target.publishedAt ? new Date(Date.parse(target.publishedAt) + 4000) : at((target.publishedAfter ?? 1) * 60 + 4)
    return [...run, { title: `Published on ${platform}`, meta: clock(publishedAt), tone: 'success' }]
  }
  const rejected: TimelineEvent[] = target.error ? [{ title: target.error.title, meta: `${clock(at(65))} · ${target.error.code}`, tone: 'danger' }] : []
  if (target.status === 'failed') return [...run, ...rejected]
  if (target.status === 'processing') {
    if (target.retried) {
      return [...run, ...rejected, { title: 'Retry requested', meta: `Just now · ${post.createdBy}`, tone: 'done' }, { title: 'Queued', meta: 'Waiting for an upload slot', tone: 'info' }]
    }
    return [...run.slice(0, -1), { ...run[run.length - 1]!, meta: `${clock(at(20))} · ${target.progress ?? 0}%` }]
  }
  // cancelled while processing / after a failure
  return [...run, ...rejected, { title: 'Cancelled', meta: `Just now · ${post.createdBy}`, tone: 'done' }]
}
