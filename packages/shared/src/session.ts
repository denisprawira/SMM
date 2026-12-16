import { z } from 'zod'
import { ClockInfoSchema } from './clock.ts'
import { ProviderModeSchema, RoleSchema } from './primitives.ts'

/** `GET /api/session` — the web's existing `Session` plus additive fields (marked +). */
export const SessionSchema = z.object({
  user: z.object({
    /** + */
    id: z.string(),
    firstName: z.string(),
    name: z.string(),
    initials: z.string(),
    email: z.string(),
  }),
  workspace: z.object({
    /** + */
    id: z.string(),
    name: z.string(),
    initial: z.string(),
    plan: z.string(),
    members: z.number(),
    connectedAccounts: z.number(),
    /** + IANA zone. */
    timeZone: z.string(),
    /** + monday | sunday | saturday */
    weekStart: z.string(),
    /** + publishing default (create-post stagger default). */
    stagger: z.boolean(),
  }),
  drive: z.object({ email: z.string(), usedTb: z.number(), totalTb: z.number(), connected: z.boolean() }),
  /** Unresolved failed publish jobs — drives the Post Monitoring badge. */
  failedJobs: z.number(),
  /** + */
  role: RoleSchema,
  /** + */
  clock: ClockInfoSchema,
  /** + */
  providerMode: ProviderModeSchema,
})
export type Session = z.infer<typeof SessionSchema>

/** `GET /api/health` */
export const HealthSchema = z.object({
  ok: z.boolean(),
  db: z.boolean(),
  redis: z.boolean(),
  providerMode: ProviderModeSchema,
  clock: z.object({ now: z.string(), mode: z.string() }),
})
export type Health = z.infer<typeof HealthSchema>

/** Same-origin path only ("/monitoring?status=failed"); anything else falls back to "/". */
export const RedirectPathSchema = z
  .string()
  .max(2048)
  .refine((v) => v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\'), 'Redirect must be a same-origin path')

export const AuthStartQuerySchema = z.object({ redirect: RedirectPathSchema.optional() })
export type AuthStartQuery = z.infer<typeof AuthStartQuerySchema>

export const DevLoginBodySchema = z.object({ userId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() })
export type DevLoginBody = z.infer<typeof DevLoginBodySchema>
export const DevLoginQuerySchema = z.object({ redirect: RedirectPathSchema.optional(), userId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() })
