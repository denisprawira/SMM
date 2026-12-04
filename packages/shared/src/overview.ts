// Overview contracts (DESIGN §5.2 #7, §5.3 "Overview"). Imported by subpath: `import { … } from '@smm/shared/overview'`.
import { z } from 'zod'
import { IsoDateSchema, PlatformSchema, ThumbnailToneSchema } from './primitives.ts'

/* ── #7 GET /api/overview?range=&account= ─────────────────────────── */

export const OVERVIEW_RANGES = ['7d', '30d', '90d'] as const
export const OverviewRangeSchema = z.enum(OVERVIEW_RANGES)
export type OverviewRange = z.infer<typeof OverviewRangeSchema>
export const OVERVIEW_RANGE_DAYS: Record<OverviewRange, number> = { '7d': 7, '30d': 30, '90d': 90 }

/** Same shape rule as the analytics account filter (`all` or an `AccountGroup.key`); the server checks the key exists. */
export const OverviewAccountSchema = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, 'Invalid account filter')

export const OverviewQuerySchema = z.object({
  range: OverviewRangeSchema.default('30d'),
  account: OverviewAccountSchema.default('all'),
})
export type OverviewQuery = z.infer<typeof OverviewQuerySchema>

export const ATTENTION_ACTIONS = ['retry', 'details', 'reconnect'] as const

/** One "Needs attention" row: a failed publish target, or an account whose token is expiring / expired. */
export const AttentionItemSchema = z.object({
  /** Target id (`job_…`) for `failed`, account id (`acc_…`) for `reauth`. */
  id: z.string(),
  /** `failed` = publish job failed; `reauth` = account token expiring/expired. */
  kind: z.enum(['failed', 'reauth']),
  platform: PlatformSchema,
  title: z.string(),
  /** "TikTok · @northwind.studio" · "Facebook Page · token expired" */
  context: z.string(),
  reason: z.string(),
  /** `retry` → POST /api/monitoring/jobs/retry · `details` → the Monitoring drawer · `reconnect` → accounts reconnect. */
  action: z.enum(ATTENTION_ACTIONS),
})
export type AttentionItem = z.infer<typeof AttentionItemSchema>

export const PostSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  /** "Today · 4:30 PM" · "Tomorrow · 9:00 AM" · "Sun, Nov 23 · 6:00 PM" (upcoming); "1h ago" · "Yesterday" (recent). */
  when: z.string(),
  /** Compact date for mobile, e.g. "Sun · 6:00 PM". */
  whenShort: z.string(),
  tone: ThumbnailToneSchema,
  platforms: z.array(PlatformSchema),
})
export type PostSummary = z.infer<typeof PostSummarySchema>

export const RecentPostSchema = PostSummarySchema.extend({
  /** "1h ago · 218K views" */
  meta: z.string(),
})
export type RecentPost = z.infer<typeof RecentPostSchema>

/** One day of the "Views & engagement" chart. */
export const TrendPointSchema = z.object({
  date: IsoDateSchema,
  views: z.number(),
  engagement: z.number(),
  /** Views normalised to the fixed 0–200 domain of the tablet/mobile sparkline (window max → 180). */
  spark: z.number(),
})
export type TrendPoint = z.infer<typeof TrendPointSchema>

export const OverviewDataSchema = z.object({
  metrics: z.object({
    published: z.object({ value: z.number(), delta: z.number() }),
    /** `nextAt` "4:30 PM", `nextLabel` "today at 4:30 PM" (workspace time zone). */
    scheduled: z.object({ value: z.number(), nextAt: z.string(), nextLabel: z.string() }),
    attention: z.object({ failed: z.number(), reauth: z.number() }),
    /** `value` compact ("1.28M"), `deltaPct` rounded to 0.1. */
    views: z.object({ value: z.string(), deltaPct: z.number() }),
    engagement: z.object({ value: z.string(), deltaPct: z.number() }),
    engagementRate: z.object({ value: z.number(), deltaPt: z.number() }),
  }),
  /** Visible platforms in Analytics order (tiktok, instagram, youtube, facebook). */
  platformSplit: z.array(z.object({ platform: PlatformSchema, value: z.string(), deltaPct: z.number() })),
  /** One point per day of the window (7, 30 or 90), oldest first. */
  trend: z.array(TrendPointSchema),
  attention: z.array(AttentionItemSchema),
  upcoming: z.array(PostSummarySchema),
  recent: z.array(RecentPostSchema),
})
export type OverviewData = z.infer<typeof OverviewDataSchema>
