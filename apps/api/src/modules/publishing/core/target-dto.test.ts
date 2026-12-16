import { jobError } from '@smm/shared'
import { describe, expect, it } from 'vitest'
import { toCalendarPost, toJobPost, type PostWithRelations } from './target-dto.js'

const account = (id: string, platform: string, name: string, handle: string, profileUrl: string | null = null) => ({ id, platform, name, handle, profileUrl }) as never
const t = (over: Record<string, unknown>) =>
  ({ retried: false, progress: null, error: null, cancelledFrom: null, publishedAt: null, pausedReason: null, scheduledAt: null, ...over }) as never

const post = {
  id: 'post_spring',
  title: 'Spring drop teaser',
  tone: 'berry',
  timezone: 'America/New_York',
  createdAt: new Date('2025-11-18T21:12:00Z'),
  createdBy: { name: 'Maya Rahman' },
  media: [{ name: 'spring_drop_teaser_cut2.mp4', kind: 'video', durationLabel: '11:02', sizeMb: 1840 }],
  targets: [
    t({ id: 'job_8f21c4', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'failed', scheduledAt: new Date('2025-11-19T14:00:00Z'), error: jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }), account: account('acc_tt_studio', 'tiktok', 'Northwind Studio', '@northwind.studio', 'https://www.tiktok.com/@northwind.studio') }),
    t({ id: 'job_5c90d2', accountId: 'acc_fb_studio', platform: 'facebook', status: 'published', scheduledAt: new Date('2025-11-19T14:00:00Z'), publishedAt: new Date('2025-11-19T14:02:00Z'), account: account('acc_fb_studio', 'facebook', 'Northwind Studio', 'facebook.com/northwindstudio') }),
    t({ id: 'job_cx', accountId: 'acc_ig_studio', platform: 'instagram', status: 'cancelled', cancelledFrom: 'scheduled', scheduledAt: new Date('2025-11-19T14:00:00Z'), account: account('acc_ig_studio', 'instagram', 'Northwind Studio', '@northwind.studio') }),
  ],
} as unknown as PostWithRelations

describe('toCalendarPost', () => {
  it('wall clock in the post zone, zone label, cancelled targets dropped, error.short on failures', () => {
    expect(toCalendarPost(post)).toEqual({
      id: 'post_spring',
      title: 'Spring drop teaser',
      fileName: 'spring_drop_teaser_cut2.mp4',
      tone: 'berry',
      kind: 'video',
      timezone: 'America/New_York (EST)',
      targets: [
        { id: 'job_8f21c4', accountId: 'acc_tt_studio', platform: 'tiktok', handle: '@northwind.studio', status: 'failed', at: '2025-11-19T09:00', error: 'Video exceeds 10 min limit' },
        { id: 'job_5c90d2', accountId: 'acc_fb_studio', platform: 'facebook', handle: 'Northwind Studio', status: 'published', at: '2025-11-19T09:00' },
      ],
    })
  })
})

describe('toJobPost', () => {
  it('legacy monitoring fields + ISO additions', () => {
    const j = toJobPost(post, 'America/New_York')
    expect(j).toMatchObject({ id: 'post_spring', file: 'spring_drop_teaser_cut2.mp4', duration: '11:02', sizeMb: 1840, day: 19, minutes: 540, createdAt: 'Nov 18, 4:12 PM', createdBy: 'Maya Rahman', scheduledAt: '2025-11-19T14:00:00.000Z', createdAtIso: '2025-11-18T21:12:00.000Z' })
    expect(j.targets[0]).toEqual({ id: 'job_8f21c4', account: 'acc_tt_studio', platform: 'tiktok', status: 'failed', error: jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }), accountHandle: '@northwind.studio', accountUrl: 'https://www.tiktok.com/@northwind.studio' })
    expect(j.targets[1]).toMatchObject({ status: 'published', publishedAfter: 2, publishedAt: '2025-11-19T14:02:00.000Z', accountHandle: 'Northwind Studio', accountUrl: '' })
    expect(j.targets[2]).toMatchObject({ status: 'cancelled', cancelledFrom: 'scheduled' })
  })

  it('unscheduled drafts → day/minutes/scheduledAt null', () => {
    const draft = { ...post, targets: [t({ id: 'job_d', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'draft', account: account('acc_tt_studio', 'tiktok', 'N', '@n') })] } as unknown as PostWithRelations
    expect(toJobPost(draft, 'America/New_York')).toMatchObject({ day: null, minutes: null, scheduledAt: null })
  })
})
