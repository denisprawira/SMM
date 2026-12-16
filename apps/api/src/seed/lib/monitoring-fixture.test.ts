import { describe, expect, it } from 'vitest'
import { ERRORS, monitoringFixture, slug } from './monitoring-fixture.js'
import { fixtureScheduledAt } from '../posts.js'

describe('monitoring fixture (DESIGN §9.4)', () => {
  const posts = monitoringFixture()
  const targets = posts.flatMap((p) => p.targets)

  it('64 posts · 182 targets with the Figma tab counts', () => {
    expect(posts).toHaveLength(64)
    expect(targets).toHaveLength(182)
    const counts: Record<string, number> = {}
    for (const t of targets) counts[t.status] = (counts[t.status] ?? 0) + 1
    expect(counts).toEqual({ scheduled: 36, processing: 2, published: 138, failed: 3, cancelled: 2, draft: 1 })
    expect(new Set(targets.map((t) => t.id)).size).toBe(182)
    expect(new Set(posts.map((p) => p.id)).size).toBe(64)
  })

  it('display order: featured, generated scheduled ascending, generated past descending', () => {
    expect(posts.slice(0, 9).map((p) => p.id)).toEqual(['post_spring', 'post_studio', 'post_store', 'post_seams', 'post_morning', 'post_autumn', 'post_holiday', 'post_bf', 'post_fabric_care_tips_3'])
    expect(posts.at(-1)!.id).toBe('post_ironing_like_a_pro')
    const live = posts.find((p) => p.id === 'post_black_friday_teaser_final')!
    expect([live.day, live.minutes, live.createdAt, live.targets.map((t) => `${t.id}:${t.status}:${t.progress ?? ''}:${t.publishedAfter ?? ''}`)]).toEqual([
      21,
      735,
      'Nov 18, 10:40 AM',
      ['job_254a53:published::1', 'job_256942:processing:22:', 'job_258831:published::3'],
    ])
  })

  it('generated rows match the mock (spot checks)', () => {
    const p = posts.find((x) => x.id === 'post_holiday_window_reveal')!
    expect(p).toMatchObject({ file: 'holiday_window_reveal.mp4', duration: '2:34', sizeMb: 186, tone: 'forest', day: 23, minutes: 1080, createdAt: 'Nov 21, 12:14 PM', createdBy: 'Lena Fischer' })
    expect(p.targets.map((t) => `${t.id}:${t.account}`)).toEqual(['job_01c3d9:tt-studio', 'job_01e2c8:ig-shop', 'job_0201b7:yt-studio'])
    expect(slug('Founders’ Q&A part 2')).toBe('founders_q_a_part_2')
    expect(slug('Repair café recap')).toBe('repair_caf_recap')
  })

  it('errors are byte-identical to the mock’s ERRORS', () => {
    expect(ERRORS).toEqual({
      duration: {
        title: 'Rejected by TikTok',
        message: 'Video exceeds TikTok’s 10 min limit',
        short: 'Video exceeds 10 min limit',
        detail: 'The video is 11:02 long. TikTok accepts videos up to 10:00 through the API.',
        code: 'ERR_DURATION_LIMIT',
        howToFix: 'Trim the file in Drive to under 10 minutes, or swap in a shorter cut, then retry. Other targets aren’t affected.',
        remedy: 'replace-media',
      },
      quota: {
        title: 'Upload quota exceeded',
        message: 'Daily upload quota exceeded — retry after 12:00 AM PT',
        short: 'Daily upload quota exceeded',
        detail: 'This channel reached YouTube’s daily upload quota. Uploads open again when the quota resets at 12:00 AM PT.',
        code: 'ERR_QUOTA_EXCEEDED',
        howToFix: 'Retry after 12:00 AM PT. The file stays in your Drive, so nothing needs to be re-selected.',
        remedy: 'wait',
      },
      permission: {
        title: 'Rejected by Facebook',
        message: 'Page permission revoked',
        short: 'Page permission revoked',
        detail: 'Relay no longer has permission to publish to the Northwind Studio Page.',
        code: 'ERR_PERMISSION_REVOKED',
        howToFix: 'Reconnect the Facebook Page in Social Accounts, then retry. Other targets aren’t affected.',
        remedy: 'reconnect',
      },
    })
  })

  it('schedules are New York wall clock (EST, UTC−5)', () => {
    expect(fixtureScheduledAt({ day: 19, minutes: 540 })?.toISOString()).toBe('2025-11-19T14:00:00.000Z')
    expect(fixtureScheduledAt({ day: 21, minutes: 990 })?.toISOString()).toBe('2025-11-21T21:30:00.000Z')
    expect(fixtureScheduledAt({ day: null, minutes: null })).toBeNull()
  })
})
