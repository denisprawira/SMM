import { z } from 'zod'
import { JobErrorSchema } from './job-errors.ts'
import { MediaKindSchema, PlatformSchema, PublishStatusSchema, ThumbnailToneSchema, type Platform } from './primitives.ts'

/**
 * Post / target DTOs produced by the foundation's publishing-core mappers and used by several packages
 * (Calendar, Monitoring, Overview, Create post). Feature files re-export what they need.
 */

export const PAUSE_REASONS = ['drive_disconnected', 'account_disconnected'] as const
export const PauseReasonSchema = z.enum(PAUSE_REASONS)
export type PauseReason = z.infer<typeof PauseReasonSchema>

/* ── Calendar ──────────────────────────────────────────────────────── */

/** Publishing status per target (cancelled targets never show on the calendar). */
export const CalendarStatusSchema = z.enum(['scheduled', 'processing', 'published', 'failed', 'draft'])
export type CalendarStatus = z.infer<typeof CalendarStatusSchema>

/** One target = one platform + account. Each target keeps its own time. */
export const CalendarTargetSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  platform: PlatformSchema,
  /** Account display label ("@northwind.studio" / "Northwind Studio"). */
  handle: z.string(),
  status: CalendarStatusSchema,
  /** Wall-clock `YYYY-MM-DDTHH:mm` in the post's time zone. */
  at: z.string(),
  /** `error.short`, failed targets only. */
  error: z.string().optional(),
})
export type CalendarTarget = z.infer<typeof CalendarTargetSchema>

export const CalendarPostSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Drive file the post publishes (streamed from the customer's Drive). */
  fileName: z.string(),
  tone: ThumbnailToneSchema,
  kind: MediaKindSchema,
  /** Calendar time-zone label, e.g. "America/New_York (EST)". */
  timezone: z.string(),
  targets: z.array(CalendarTargetSchema),
  /** Retry wait reached its 15 second limit while targets are still processing. */
  pending: z.boolean().optional(),
})
export type CalendarPost = z.infer<typeof CalendarPostSchema>

/* ── Monitoring ────────────────────────────────────────────────────── */

export const JobTargetSchema = z.object({
  /** Publishing job id — one job per target (platform + account). */
  id: z.string(),
  /** Social account id (`acc_*`). */
  account: z.string(),
  platform: PlatformSchema,
  status: PublishStatusSchema,
  /** Minutes after the scheduled time the platform confirmed the post. */
  publishedAfter: z.number().optional(),
  /** Upload progress, 0–100, while `processing`. */
  progress: z.number().optional(),
  /** Last rejection (kept after a retry so the timeline can show it). */
  error: JobErrorSchema.optional(),
  retried: z.boolean().optional(),
  /** Status before a cancel, so it can be undone. */
  cancelledFrom: PublishStatusSchema.optional(),
  /** + ISO instant the platform confirmed the post. */
  publishedAt: z.string().optional(),
  /** + account display label. */
  accountHandle: z.string(),
  /** + account profile URL ('' when unknown). */
  accountUrl: z.string(),
  /** + set while the target is paused (Drive / account disconnected). */
  pausedReason: PauseReasonSchema.optional(),
})
export type JobTarget = z.infer<typeof JobTargetSchema>

export const JobPostSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Drive file name — media is streamed from the customer's Drive, never stored. */
  file: z.string(),
  duration: z.string(),
  sizeMb: z.number(),
  tone: ThumbnailToneSchema,
  /** Day of month of the schedule in the workspace zone; `null` = not scheduled (draft). */
  day: z.number().nullable(),
  /** Scheduled time, minutes after midnight (workspace zone). */
  minutes: z.number().nullable(),
  /** "Nov 18, 4:12 PM" (workspace zone). */
  createdAt: z.string(),
  /** Author's full name. */
  createdBy: z.string(),
  targets: z.array(JobTargetSchema),
  /** + ISO schedule of the post's first scheduled target; `null` = not scheduled. */
  scheduledAt: z.string().nullable(),
  /** + ISO creation instant. */
  createdAtIso: z.string(),
})
export type JobPost = z.infer<typeof JobPostSchema>

export const StatusCountsSchema = z.object({
  all: z.number(),
  draft: z.number(),
  scheduled: z.number(),
  processing: z.number(),
  published: z.number(),
  failed: z.number(),
  cancelled: z.number(),
})
export type StatusCounts = z.infer<typeof StatusCountsSchema>

export const JobsPageSchema = z.object({
  grouped: z.boolean(),
  posts: z.array(JobPostSchema),
  rows: z.array(z.object({ post: JobPostSchema, targetId: z.string() })),
  counts: StatusCountsSchema,
  totalPosts: z.number(),
  totalTargets: z.number(),
  page: z.number(),
  pageCount: z.number(),
})
export type JobsPage = z.infer<typeof JobsPageSchema>

export const JobDetailSchema = z.object({ post: JobPostSchema, focusId: z.string() })
export type JobDetail = z.infer<typeof JobDetailSchema>

/** Bulk target actions (retry / cancel / restore). */
export const OutcomeSchema = z.object({
  changed: z.array(z.object({ id: z.string(), title: z.string(), platform: PlatformSchema })),
})
export type Outcome = z.infer<typeof OutcomeSchema>
export type OutcomeItem = { id: string; title: string; platform: Platform }

/* ── Occupancy (#34, served by publishing core so Create post and Calendar both use it) ─────────── */

const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
export const OCCUPANCY_MAX_DAYS = 62

/** `GET /api/calendar/occupancy?from&to` — inclusive workspace-zone dates, at most 62 days. */
export const OccupancyQuerySchema = z
  .object({ from: IsoDay, to: IsoDay })
  .refine((q) => q.from <= q.to, { message: 'from must be on or before to', path: ['from'] })
  .refine((q) => (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000 < OCCUPANCY_MAX_DAYS, {
    message: `The range can span at most ${OCCUPANCY_MAX_DAYS} days`,
    path: ['to'],
  })
export type OccupancyQuery = z.infer<typeof OccupancyQuerySchema>

/** `'YYYY-MM-DD'` (workspace zone) → minutes after midnight of each post's first target that day, ascending. */
export const OccupancySchema = z.record(z.string(), z.array(z.number()))
export type Occupancy = z.infer<typeof OccupancySchema>
