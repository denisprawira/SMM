import { z } from 'zod'

/** Sandbox scenario flags stored on `workspaces.sandbox` (DESIGN §6.3). Ignored in live mode. */
export const SandboxScenarioSchema = z.object({
  /** First analytics refresh → YouTube 503, then cleared. */
  youtubeInsightsOutage: z.boolean(),
  /** ISO; YouTube uploads fail with ERR_QUOTA_EXCEEDED until the clock passes it. */
  youtubeQuotaExhaustedUntil: z.string().nullable(),
  /** Simulated streaming speed. */
  uploadMbps: z.number().positive(),
  oauthDelayMs: z.number().int().nonnegative(),
  reconnectDelayMs: z.number().int().nonnegative(),
})
export type SandboxScenario = z.infer<typeof SandboxScenarioSchema>
export const SandboxScenarioPatchSchema = SandboxScenarioSchema.partial().strict()

export const DEFAULT_SANDBOX_SCENARIO: SandboxScenario = {
  youtubeInsightsOutage: false,
  youtubeQuotaExhaustedUntil: null,
  uploadMbps: 80,
  oauthDelayMs: 2400,
  reconnectDelayMs: 1500,
}

/** Per-account sandbox flags on `social_accounts.provider_meta.sandbox`. */
export const SandboxAccountFlagsSchema = z.object({
  permissionRevoked: z.boolean().optional(),
  tokenRefreshFails: z.boolean().optional(),
})
export type SandboxAccountFlags = z.infer<typeof SandboxAccountFlagsSchema>

/** `POST /api/dev/clock` */
export const DevClockBodySchema = z
  .object({
    now: z.iso.datetime({ offset: true }).optional(),
    advanceMinutes: z.number().int().min(-525_600).max(525_600).optional(),
    mode: z.enum(['fixed', 'offset']).optional(),
  })
  .strict()
export type DevClockBody = z.infer<typeof DevClockBodySchema>
