import { z } from 'zod'

export const CLOCK_MODES = ['system', 'fixed', 'offset'] as const
export const ClockModeSchema = z.enum(CLOCK_MODES)
export type ClockMode = z.infer<typeof ClockModeSchema>

/** The server clock as the web sees it (`session.clock`, `GET/POST /api/dev/clock`). */
export const ClockInfoSchema = z.object({
  /** ISO instant. */
  now: z.string(),
  nowMs: z.number(),
  /** `YYYY-MM-DD` in `timeZone`. */
  today: z.string(),
  timeZone: z.string(),
  mode: ClockModeSchema,
  /** `true` when time does not advance (fixed mode) — the web then never adds elapsed browser time. */
  frozen: z.boolean(),
})
export type ClockInfo = z.infer<typeof ClockInfoSchema>
