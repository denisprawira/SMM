import { z } from 'zod'
import { PlatformSchema } from './primitives.ts'
import { CalendarPostSchema } from './publishing.ts'

const MonthKeySchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM')
const WallClockSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, 'Expected YYYY-MM-DDTHH:mm')

/** #33 `GET /api/calendar/posts?month=YYYY-MM`. */
export const CalendarPostsQuerySchema = z.object({ month: MonthKeySchema }).strict()
export type CalendarPostsQuery = z.infer<typeof CalendarPostsQuerySchema>
export const CalendarPostsSchema = z.array(CalendarPostSchema)

/** #35 `PATCH /api/posts/:id/schedule`. */
export const RescheduleBodySchema = z.object({
  changes: z.array(z.object({ targetId: z.string().min(1).max(64), at: WallClockSchema }).strict()).max(100),
  timezone: z.string().optional(),
}).strict()
export type RescheduleBody = z.infer<typeof RescheduleBodySchema>

/** #38 `POST /api/posts/:id/retry?wait=true`. */
export const RetryPostQuerySchema = z.object({
  wait: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
}).strict()
export type RetryPostQuery = z.infer<typeof RetryPostQuerySchema>

/** `POST /api/posts/:id/delete-everywhere` — deletes the live copies on each platform, then the post (if none failed). */
export const DeleteEverywhereResultSchema = z.object({
  /** The post was removed from Relay too (no platform failed). */
  deleted: z.boolean(),
  post: CalendarPostSchema,
  /** Deleted on these platforms (or already gone). */
  removed: z.array(PlatformSchema),
  /** No delete API (TikTok): delete it in the app by hand. */
  manual: z.array(PlatformSchema),
  failed: z.array(z.object({ platform: PlatformSchema, message: z.string() })),
})
export type DeleteEverywhereResult = z.infer<typeof DeleteEverywhereResultSchema>

export { CalendarPostSchema, CalendarStatusSchema } from './publishing.ts'
export type { CalendarPost, CalendarTarget, CalendarStatus } from './publishing.ts'
