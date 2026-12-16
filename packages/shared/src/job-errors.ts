import { z } from 'zod'
import { PLATFORM_LABEL, type Platform } from './primitives.ts'

export const JOB_REMEDIES = ['replace-media', 'reconnect', 'wait', 'retry'] as const
export const JobRemedySchema = z.enum(JOB_REMEDIES)
export type JobRemedy = z.infer<typeof JobRemedySchema>

/** A target's last rejection, as stored in `publish_targets.error` and shown by Monitoring / Calendar / Overview. */
export const JobErrorSchema = z.object({
  /** Drawer heading, e.g. "Rejected by TikTok". */
  title: z.string(),
  /** Table "Error" column. */
  message: z.string(),
  /** Mobile card copy. */
  short: z.string(),
  detail: z.string(),
  code: z.string(),
  howToFix: z.string(),
  /** Secondary remedy offered next to "Retry now". */
  remedy: JobRemedySchema,
})
export type JobError = z.infer<typeof JobErrorSchema>

export const JOB_ERROR_CODES = [
  'ERR_DURATION_LIMIT',
  'ERR_QUOTA_EXCEEDED',
  'ERR_PERMISSION_REVOKED',
  'ERR_TOKEN_EXPIRED',
  'ERR_FILE_MISSING',
  'ERR_UNSUPPORTED_MEDIA',
  'ERR_PLATFORM_REJECTED',
  'ERR_PROVIDER_UNAVAILABLE',
] as const
export const JobErrorCodeSchema = z.enum(JOB_ERROR_CODES)
export type JobErrorCode = z.infer<typeof JobErrorCodeSchema>

export type JobErrorParams = {
  /** ERR_DURATION_LIMIT: the file length, "11:02". */
  duration?: string
  /** ERR_DURATION_LIMIT: platform limit in minutes (default TikTok 10, Instagram 15). */
  limitMin?: number
  /** ERR_PERMISSION_REVOKED: Page / account name. */
  page?: string
  /** ERR_TOKEN_EXPIRED: account display label. */
  account?: string
  /** ERR_FILE_MISSING / ERR_UNSUPPORTED_MEDIA: file name. */
  file?: string
  /** ERR_PLATFORM_REJECTED: provider's reason. */
  reason?: string
}

const DEFAULT_LIMIT_MIN: Partial<Record<Platform, number>> = { tiktok: 10, instagram: 15, facebook: 240, youtube: 720 }
const OTHERS = 'Other targets aren’t affected.'

/**
 * `(code, platform, params)` → full JobError. The three seeded errors are byte-identical to the monitoring mock:
 * `jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' })`, `jobError('ERR_QUOTA_EXCEEDED', 'youtube')`,
 * `jobError('ERR_PERMISSION_REVOKED', 'facebook', { page: 'Northwind Studio' })`.
 */
export function jobError(code: JobErrorCode, platform: Platform, params: JobErrorParams = {}): JobError {
  const P = PLATFORM_LABEL[platform]
  switch (code) {
    case 'ERR_DURATION_LIMIT': {
      const limit = params.limitMin ?? DEFAULT_LIMIT_MIN[platform] ?? 10
      return {
        title: `Rejected by ${P}`,
        message: `Video exceeds ${P}’s ${limit} min limit`,
        short: `Video exceeds ${limit} min limit`,
        detail: `The video is ${params.duration ?? 'too'} long. ${P} accepts videos up to ${limit}:00 through the API.`,
        code,
        howToFix: `Trim the file in Drive to under ${limit} minutes, or swap in a shorter cut, then retry. ${OTHERS}`,
        remedy: 'replace-media',
      }
    }
    case 'ERR_QUOTA_EXCEEDED':
      return {
        title: 'Upload quota exceeded',
        message: 'Daily upload quota exceeded — retry after 12:00 AM PT',
        short: 'Daily upload quota exceeded',
        detail: `This channel reached ${P}’s daily upload quota. Uploads open again when the quota resets at 12:00 AM PT.`,
        code,
        howToFix: 'Retry after 12:00 AM PT. The file stays in your Drive, so nothing needs to be re-selected.',
        remedy: 'wait',
      }
    case 'ERR_PERMISSION_REVOKED': {
      const noun = platform === 'facebook' ? 'Page' : 'account'
      const thing = platform === 'facebook' ? 'Facebook Page' : `${P} account`
      return {
        title: `Rejected by ${P}`,
        message: `${platform === 'facebook' ? 'Page' : 'Account'} permission revoked`,
        short: `${platform === 'facebook' ? 'Page' : 'Account'} permission revoked`,
        detail: `Relay no longer has permission to publish to the ${params.page ?? P} ${noun}.`,
        code,
        howToFix: `Reconnect the ${thing} in Social Accounts, then retry. ${OTHERS}`,
        remedy: 'reconnect',
      }
    }
    case 'ERR_TOKEN_EXPIRED':
      return {
        title: `${P} sign-in expired`,
        message: `${P} access expired — reconnect the account`,
        short: 'Access token expired',
        detail: `Relay’s access to ${params.account ?? `the ${P} account`} expired before the post went out.`,
        code,
        howToFix: `Reconnect the account in Social Accounts, then retry. ${OTHERS}`,
        remedy: 'reconnect',
      }
    case 'ERR_FILE_MISSING':
      return {
        title: 'File not found in Drive',
        message: 'Media file is no longer in Google Drive',
        short: 'File missing from Drive',
        detail: `${params.file ?? 'The file'} was moved, deleted or is no longer shared with Relay.`,
        code,
        howToFix: `Restore the file in Drive or swap in another file, then retry. ${OTHERS}`,
        remedy: 'replace-media',
      }
    case 'ERR_UNSUPPORTED_MEDIA':
      return {
        title: `Rejected by ${P}`,
        message: `${P} can’t publish this file`,
        short: 'Unsupported media',
        detail: `${params.file ?? 'This file'} isn’t a format ${P} accepts through the API.`,
        code,
        howToFix: `Swap in a supported file, or remove the ${P} target, then retry. ${OTHERS}`,
        remedy: 'replace-media',
      }
    case 'ERR_PLATFORM_REJECTED':
      return {
        title: `Rejected by ${P}`,
        message: `${P} rejected the post`,
        short: `Rejected by ${P}`,
        detail: params.reason ? `${P} returned: ${params.reason}` : `${P} rejected the upload without giving a reason.`,
        code,
        howToFix: `Check the post settings for ${P}, then retry. ${OTHERS}`,
        remedy: 'retry',
      }
    case 'ERR_PROVIDER_UNAVAILABLE':
      return {
        title: `${P} is unavailable`,
        message: `${P} API unavailable — retry later`,
        short: `${P} unavailable`,
        detail: `${P} didn’t respond while Relay was publishing. Nothing was posted.`,
        code,
        howToFix: `Wait a few minutes, then retry. ${OTHERS}`,
        remedy: 'wait',
      }
  }
}

export const isJobErrorCode = (v: unknown): v is JobErrorCode => JOB_ERROR_CODES.includes(v as JobErrorCode)
