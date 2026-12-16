// Analytics contracts (DESIGN §5.2 #9–#13). Imported by subpath: `import { … } from '@smm/shared/analytics'`.
import { z } from 'zod'
import { IsoDateSchema, PlatformSchema, ThumbnailToneSchema, type Platform } from './primitives.ts'
import { addDaysIso, daysBetweenIso } from './time.ts'

/** Analytics keep 180 days of daily history; the picker exposes the last 90. */
export const ANALYTICS_HISTORY_DAYS = 180
export const ANALYTICS_MAX_RANGE_DAYS = 90

/** A real calendar day (`2025-02-30` is rejected). */
export const AnalyticsDaySchema = IsoDateSchema.refine((v) => {
  const t = Date.parse(`${v}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v
}, 'Not a valid date')

/** Inclusive number of days in `[from, to]`. */
export const rangeDays = (from: string, to: string) => daysBetweenIso(from, to) + 1
/** First selectable day for a given last day of data (`dataEnd − 89`). */
export const analyticsDataStart = (dataEnd: string) => addDaysIso(dataEnd, -(ANALYTICS_MAX_RANGE_DAYS - 1))

/* ── #9 GET /api/analytics/meta ────────────────────────────────────── */

export const AnalyticsAccountOptionSchema = z.object({
  /** URL value (`AccountGroup.key`), e.g. `northwind.studio`. */
  value: z.string(),
  label: z.string(),
  /** Platforms the group publishes to (may have no data yet). */
  platforms: z.array(PlatformSchema),
  accountIds: z.array(z.string()),
})
export type AnalyticsAccountOption = z.infer<typeof AnalyticsAccountOptionSchema>

export const AnalyticsMetaSchema = z.object({
  /** First selectable day (`dataEnd − 89`). */
  dataStart: IsoDateSchema,
  /** Last complete day of data. */
  dataEnd: IsoDateSchema,
  maxRangeDays: z.number(),
  historyDays: z.number(),
  accounts: z.array(AnalyticsAccountOptionSchema),
})
export type AnalyticsMeta = z.infer<typeof AnalyticsMetaSchema>

/* ── #10 GET /api/analytics ────────────────────────────────────────── */

export const AnalyticsPlatformFilterSchema = z.union([PlatformSchema, z.literal('all')])
export type AnalyticsPlatformFilter = z.infer<typeof AnalyticsPlatformFilterSchema>

/**
 * Shape checks only; the server also checks that both days are within `[dataStart, dataEnd]` (they depend on the data)
 * and that `account` is `all` or a known group key. Omitting `from`/`to` means the last 30 days.
 */
export const AnalyticsQuerySchema = z
  .object({
    from: AnalyticsDaySchema.optional(),
    to: AnalyticsDaySchema.optional(),
    platform: AnalyticsPlatformFilterSchema.default('all'),
    account: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,64}$/, 'Invalid account filter')
      .default('all'),
  })
  .refine((q) => (q.from === undefined) === (q.to === undefined), { message: 'Send both from and to, or neither.', path: ['from'] })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'The start date must be on or before the end date.', path: ['from'] })
  .refine((q) => !q.from || !q.to || rangeDays(q.from, q.to) <= ANALYTICS_MAX_RANGE_DAYS, {
    message: `Pick a range of up to ${ANALYTICS_MAX_RANGE_DAYS} days.`,
    path: ['to'],
  })
export type AnalyticsQuery = z.infer<typeof AnalyticsQuerySchema>

/** Server-side filters (the web query key). Sorting is client-side. */
export type AnalyticsFilters = { from: string; to: string; platform: AnalyticsPlatformFilter; account: string }

export const SyncStatusSchema = z.object({
  status: z.enum(['ok', 'error']),
  /** Epoch ms of the last SUCCESSFUL sync. */
  lastSyncAt: z.number(),
  /** Platform HTTP status of the failed sync. */
  code: z.number().optional(),
})
export type SyncStatus = z.infer<typeof SyncStatusSchema>

/** One day across the four charts. Platform keys are views; only visible platforms are present. */
export const DailyPointSchema = z.object({
  date: IsoDateSchema,
  engagements: z.number(),
  /** Engagement rate, %. */
  rate: z.number(),
  published: z.number(),
  failed: z.number(),
  tiktok: z.number().optional(),
  instagram: z.number().optional(),
  youtube: z.number().optional(),
  facebook: z.number().optional(),
})
export type DailyPoint = z.infer<typeof DailyPointSchema>

export const PlatformRowSchema = z.object({
  platform: PlatformSchema,
  views: z.number(),
  /** `null` = not provided by the platform API (rendered N/A, never estimated). */
  reach: z.number().nullable(),
  likes: z.number(),
  comments: z.number(),
  shares: z.number(),
  saves: z.number().nullable(),
  engagements: z.number(),
  engRate: z.number(),
  posts: z.number(),
})
export type PlatformRow = z.infer<typeof PlatformRowSchema>

export const MetricSchema = z.object({ value: z.number().nullable(), delta: z.number().nullable() })
export type Metric = z.infer<typeof MetricSchema>

export const ContentRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  tone: ThumbnailToneSchema,
  publishedAt: IsoDateSchema,
  platforms: z.array(PlatformSchema),
  views: z.number(),
  engRate: z.number(),
  likes: z.number(),
  comments: z.number(),
  shares: z.number().nullable(),
})
export type ContentRow = z.infer<typeof ContentRowSchema>

export const AnalyticsEmptySchema = z.union([z.literal(false), z.literal('no-data'), z.literal('no-match')])

export const AnalyticsDataSchema = z.object({
  /** `no-data` = account/workspace has nothing published yet; `no-match` = filters exclude every platform. */
  empty: AnalyticsEmptySchema,
  window: z.object({ from: IsoDateSchema, to: IsoDateSchema, days: z.number() }),
  /** Epoch ms of the last manual or scheduled refresh. */
  refreshedAt: z.number(),
  sync: z.object({ tiktok: SyncStatusSchema, instagram: SyncStatusSchema, youtube: SyncStatusSchema, facebook: SyncStatusSchema }),
  platforms: z.array(PlatformSchema),
  metrics: z.object({
    views: MetricSchema,
    reach: MetricSchema,
    likes: MetricSchema,
    comments: MetricSchema,
    shares: MetricSchema,
    engRate: MetricSchema,
    posts: MetricSchema,
  }),
  /** Platforms visible in this view that don't report reach (excluded from the Reach total). */
  reachExcludes: z.array(PlatformSchema),
  daily: z.array(DailyPointSchema),
  byPlatform: z.array(PlatformRowSchema),
  content: z.array(ContentRowSchema),
})
export type AnalyticsData = z.infer<typeof AnalyticsDataSchema>

/* ── #11 POST /api/analytics/refresh · #12 POST /api/analytics/sync/:platform/retry ── */

export const RefreshResultSchema = z.object({ failed: z.array(PlatformSchema) })
export type RefreshResult = z.infer<typeof RefreshResultSchema>

export const RetrySyncResultSchema = z.object({ platform: PlatformSchema })
export type RetrySyncResult = z.infer<typeof RetrySyncResultSchema>

/* ── #13 GET /api/analytics/best-times ─────────────────────────────── */

export const BestTimesQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(10).default(3) })
export type BestTimesQuery = z.infer<typeof BestTimesQuerySchema>

/** "Best times from your analytics" (workspace time zone): wall-clock date + minutes after midnight. */
export const BestTimeSchema = z.object({ date: IsoDateSchema, minutes: z.number().int(), label: z.string() })
export type BestTime = z.infer<typeof BestTimeSchema>
export const BestTimesSchema = z.array(BestTimeSchema)

/** Analytics charts/table order. */
export const ANALYTICS_PLATFORMS: readonly Platform[] = ['tiktok', 'instagram', 'youtube', 'facebook']
