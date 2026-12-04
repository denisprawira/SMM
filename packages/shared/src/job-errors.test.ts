import { describe, expect, it } from 'vitest'
import { JOB_ERROR_CODES, jobError, JobErrorSchema } from './job-errors.ts'
import { PLATFORMS } from './primitives.ts'

describe('jobError catalog', () => {
  it('seeded errors are byte-identical to the monitoring mock', () => {
    expect(jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' })).toEqual({
      title: 'Rejected by TikTok',
      message: 'Video exceeds TikTok’s 10 min limit',
      short: 'Video exceeds 10 min limit',
      detail: 'The video is 11:02 long. TikTok accepts videos up to 10:00 through the API.',
      code: 'ERR_DURATION_LIMIT',
      howToFix: 'Trim the file in Drive to under 10 minutes, or swap in a shorter cut, then retry. Other targets aren’t affected.',
      remedy: 'replace-media',
    })
    expect(jobError('ERR_QUOTA_EXCEEDED', 'youtube')).toEqual({
      title: 'Upload quota exceeded',
      message: 'Daily upload quota exceeded — retry after 12:00 AM PT',
      short: 'Daily upload quota exceeded',
      detail: 'This channel reached YouTube’s daily upload quota. Uploads open again when the quota resets at 12:00 AM PT.',
      code: 'ERR_QUOTA_EXCEEDED',
      howToFix: 'Retry after 12:00 AM PT. The file stays in your Drive, so nothing needs to be re-selected.',
      remedy: 'wait',
    })
    expect(jobError('ERR_PERMISSION_REVOKED', 'facebook', { page: 'Northwind Studio' })).toEqual({
      title: 'Rejected by Facebook',
      message: 'Page permission revoked',
      short: 'Page permission revoked',
      detail: 'Relay no longer has permission to publish to the Northwind Studio Page.',
      code: 'ERR_PERMISSION_REVOKED',
      howToFix: 'Reconnect the Facebook Page in Social Accounts, then retry. Other targets aren’t affected.',
      remedy: 'reconnect',
    })
  })

  it('Instagram duration limit is 15 min', () => {
    expect(jobError('ERR_DURATION_LIMIT', 'instagram', { duration: '18:40' }).short).toBe('Video exceeds 15 min limit')
  })

  it('every code × platform yields a valid JobError', () => {
    for (const code of JOB_ERROR_CODES) for (const p of PLATFORMS) expect(JobErrorSchema.parse(jobError(code, p))).toMatchObject({ code })
    expect(jobError('ERR_TOKEN_EXPIRED', 'instagram').remedy).toBe('reconnect')
    expect(jobError('ERR_FILE_MISSING', 'tiktok').remedy).toBe('replace-media')
    expect(jobError('ERR_PLATFORM_REJECTED', 'tiktok').remedy).toBe('retry')
    expect(jobError('ERR_PROVIDER_UNAVAILABLE', 'youtube').remedy).toBe('wait')
  })
})
