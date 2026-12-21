import { z } from 'zod'

/** Every non-2xx API response: `{ error: { code, message, details } }` (DESIGN §5.1). */
export const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  ACCOUNT_ACCESS_DENIED: 403,
  DRIVE_READ_ONLY: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  SLUG_TAKEN: 409,
  ALREADY_MEMBER: 409,
  INVITE_PENDING: 409,
  ALREADY_CONNECTED: 409,
  DRIVE_NOT_CONNECTED: 409,
  UNPROCESSABLE: 422,
  IN_THE_PAST: 422,
  FILE_NOT_IN_DRIVE: 422,
  DRIVE_REAUTH_REQUIRED: 424,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  NOT_IMPLEMENTED: 501,
  PROVIDER_UNAVAILABLE: 503,
} as const

export type ApiErrorCode = keyof typeof ERROR_STATUS
export const API_ERROR_CODES = Object.keys(ERROR_STATUS) as ApiErrorCode[]

export const ApiErrorBodySchema = z.object({
  error: z.object({
    /** One of `ApiErrorCode`, or `HTTP_ERROR` for responses Nest produced itself. */
    code: z.string(),
    /** Always human readable — the web renders it as-is. */
    message: z.string(),
    details: z.record(z.string(), z.unknown()).default({}),
  }),
})
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>

/** First zod issue as a sentence: "draft.mediaIds: Too small…" */
export function firstIssueMessage(error: z.ZodError) {
  const issue = error.issues[0]
  if (!issue) return 'Invalid request'
  const path = issue.path.map(String).join('.')
  return path ? `${path}: ${issue.message}` : issue.message
}
