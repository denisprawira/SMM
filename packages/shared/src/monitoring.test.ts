import { describe, expect, it } from 'vitest'
import { jobError } from './job-errors.ts'
import {
  buildTimeline,
  formatClock,
  monthDayIn,
  monthRangeKey,
  MonitoringExportQuerySchema,
  MonitoringQuerySchema,
  publishedLabelAt,
  resolveMonitoringRange,
  scheduledLabelAt,
} from './monitoring.ts'
import type { JobPost, JobTarget } from './publishing.ts'

const NY = 'America/New_York'
const TODAY = '2025-11-21'

const target = (t: Partial<JobTarget> & Pick<JobTarget, 'id' | 'platform' | 'status'>): JobTarget => ({ account: 'acc_x', accountHandle: '@x', accountUrl: '', ...t })
const post = (p: Partial<JobPost> & Pick<JobPost, 'scheduledAt' | 'createdAt' | 'createdBy' | 'targets'>): JobPost => ({
  id: 'post_x',
  title: 'X',
  file: 'x.mp4',
  duration: '0:42',
  sizeMb: 100,
  tone: 'ocean',
  day: null,
  minutes: null,
  createdAtIso: '2025-11-18T21:12:00.000Z',
  ...p,
})

describe('labels', () => {
  it('formatClock is the mock’s', () => {
    expect(formatClock(540 * 60)).toBe('9:00 AM')
    expect(formatClock(750 * 60)).toBe('12:30 PM')
    expect(formatClock(0)).toBe('12:00 AM')
    expect(formatClock(540 * 60 - 30, true)).toBe('8:59:30 AM')
    expect(formatClock(1080 * 60 + 65, true)).toBe('6:01:05 PM')
  })

  it('scheduled / published labels in the workspace zone, "Today" from the server clock', () => {
    expect(scheduledLabelAt('2025-11-19T14:00:00.000Z', NY, TODAY)).toBe('Nov 19, 9:00 AM')
    expect(scheduledLabelAt('2025-11-21T17:30:00.000Z', NY, TODAY)).toBe('Today, 12:30 PM')
    expect(scheduledLabelAt('2025-11-21T17:30:00.000Z', NY, TODAY, ' · ')).toBe('Today · 12:30 PM')
    expect(scheduledLabelAt(null, NY, TODAY)).toBe('Not scheduled')
    expect(publishedLabelAt('2025-11-19T14:01:00.000Z', NY, TODAY)).toBe('Nov 19, 9:01 AM')
    expect(publishedLabelAt(undefined, NY, TODAY)).toBeNull()
    // late evening New York is already the next UTC day
    expect(scheduledLabelAt('2025-11-23T04:30:00.000Z', NY, TODAY)).toBe('Nov 22, 11:30 PM')
    expect(monthDayIn(new Date('2026-01-01T05:00:00.000Z'), NY)).toBe('Jan 1')
  })
})

describe('ranges', () => {
  it('month keys, rolling windows, unscheduled drafts only in the month of today', () => {
    expect(monthRangeKey(TODAY)).toBe('nov-2025')
    expect(resolveMonitoringRange('nov-2025', TODAY)).toEqual({ fromDate: '2025-11-01', toDate: '2025-12-01', includeUnscheduled: true })
    expect(resolveMonitoringRange('oct-2025', TODAY)).toEqual({ fromDate: '2025-10-01', toDate: '2025-11-01', includeUnscheduled: false })
    expect(resolveMonitoringRange('dec-2025', TODAY)).toEqual({ fromDate: '2025-12-01', toDate: '2026-01-01', includeUnscheduled: false })
    expect(resolveMonitoringRange('last-7', TODAY)).toEqual({ fromDate: '2025-11-15', toDate: '2025-11-22', includeUnscheduled: false })
    expect(resolveMonitoringRange('next-7', TODAY)).toEqual({ fromDate: '2025-11-21', toDate: '2025-11-28', includeUnscheduled: false })
    expect(resolveMonitoringRange('next-7', '2025-12-29')).toEqual({ fromDate: '2025-12-29', toDate: '2026-01-05', includeUnscheduled: false })
  })
})

describe('request schemas', () => {
  it('parses query-string values', () => {
    expect(MonitoringQuerySchema.parse({ grouped: 'false', page: '2', q: '  teaser ', range: 'last-7', status: 'failed' })).toEqual({ grouped: false, page: 2, q: 'teaser', range: 'last-7', status: 'failed' })
    expect(MonitoringQuerySchema.parse({ q: '   ' })).toEqual({ q: undefined })
    expect(MonitoringQuerySchema.parse({ page: '-1', grouped: 'true' })).toEqual({ page: -1, grouped: true })
  })
  it('rejects unknown values', () => {
    for (const bad of [{ range: 'nov' }, { range: 'november-2025' }, { status: 'done' }, { page: '1.5' }, { grouped: 'yes' }, { account: 'a b' }, { q: 'x'.repeat(201) }]) {
      expect(MonitoringQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })
  it('export ignores pagination keys', () => {
    expect(MonitoringExportQuerySchema.parse({ status: 'failed', page: '3', grouped: 'false' })).toEqual({ status: 'failed' })
  })
})

describe('buildTimeline (the mock’s drawer strings for the seed)', () => {
  const spring = post({
    scheduledAt: '2025-11-19T14:00:00.000Z',
    createdAt: 'Nov 18, 4:12 PM',
    createdBy: 'Maya Rahman',
    targets: [
      target({ id: 'job_3b7e10', platform: 'instagram', status: 'published', publishedAfter: 1, publishedAt: '2025-11-19T14:01:00.000Z' }),
      target({ id: 'job_8f21c4', platform: 'tiktok', status: 'failed', error: jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }) }),
      target({ id: 'job_5c90d2', platform: 'facebook', status: 'published', publishedAfter: 2, publishedAt: '2025-11-19T14:02:00.000Z' }),
    ],
  })
  const run = (platform: string) => [
    { title: 'Created', meta: 'Nov 18, 4:12 PM · Maya Rahman', tone: 'done' },
    { title: 'Queued', meta: 'Nov 19, 8:59:30 AM', tone: 'done' },
    { title: 'Fetched file from Google Drive', meta: '9:00:02 AM · streamed, not stored', tone: 'done' },
    { title: `Uploading to ${platform}`, meta: '9:00:20 AM', tone: 'info' },
  ]

  it('published / failed', () => {
    expect(buildTimeline(spring, spring.targets[0]!, NY, TODAY)).toEqual([...run('Instagram'), { title: 'Published on Instagram', meta: '9:01:04 AM', tone: 'success' }])
    expect(buildTimeline(spring, spring.targets[1]!, NY, TODAY)).toEqual([...run('TikTok'), { title: 'Rejected by TikTok', meta: '9:01:05 AM · ERR_DURATION_LIMIT', tone: 'danger' }])
    expect(buildTimeline(spring, spring.targets[2]!, NY, TODAY).at(-1)).toEqual({ title: 'Published on Facebook', meta: '9:02:04 AM', tone: 'success' })
  })

  it('retried → "Retry requested" + "Waiting for an upload slot"', () => {
    const retried = { ...spring.targets[1]!, status: 'processing' as const, progress: 0, retried: true }
    expect(buildTimeline(spring, retried, NY, TODAY).slice(-3)).toEqual([
      { title: 'Rejected by TikTok', meta: '9:01:05 AM · ERR_DURATION_LIMIT', tone: 'danger' },
      { title: 'Retry requested', meta: 'Just now · Maya Rahman', tone: 'done' },
      { title: 'Queued', meta: 'Waiting for an upload slot', tone: 'info' },
    ])
  })

  it('processing / scheduled / draft / cancelled', () => {
    const studio = post({
      scheduledAt: '2025-11-21T17:30:00.000Z',
      createdAt: 'Nov 20, 10:05 AM',
      createdBy: 'Maya Rahman',
      targets: [target({ id: 'job_2e4a71', platform: 'youtube', status: 'processing', progress: 64 }), target({ id: 'job_9a1f33', platform: 'facebook', status: 'scheduled' })],
    })
    expect(buildTimeline(studio, studio.targets[0]!, NY, TODAY)).toEqual([
      { title: 'Created', meta: 'Nov 20, 10:05 AM · Maya Rahman', tone: 'done' },
      { title: 'Queued', meta: 'Nov 21, 12:29:30 PM', tone: 'done' },
      { title: 'Fetched file from Google Drive', meta: '12:30:02 PM · streamed, not stored', tone: 'done' },
      { title: 'Uploading to YouTube', meta: '12:30:20 PM · 64%', tone: 'info' },
    ])
    expect(buildTimeline(studio, studio.targets[1]!, NY, TODAY)).toEqual([
      { title: 'Created', meta: 'Nov 20, 10:05 AM · Maya Rahman', tone: 'done' },
      { title: 'Scheduled for Today, 12:30 PM', meta: 'Media streams from Google Drive at publish time', tone: 'done' },
    ])
    const holiday = post({ scheduledAt: null, createdAt: 'Nov 20, 5:48 PM', createdBy: 'Daniel Okafor', targets: [target({ id: 'job_d1e9b3', platform: 'instagram', status: 'draft' })] })
    expect(buildTimeline(holiday, holiday.targets[0]!, NY, TODAY)).toEqual([
      { title: 'Created', meta: 'Nov 20, 5:48 PM · Daniel Okafor', tone: 'done' },
      { title: 'Not scheduled yet', meta: 'Draft — pick a time to publish', tone: 'done' },
    ])
    const bf = post({ scheduledAt: '2025-11-20T15:00:00.000Z', createdAt: 'Nov 14, 1:05 PM', createdBy: 'Maya Rahman', targets: [target({ id: 'job_f20b6c', platform: 'instagram', status: 'cancelled' })] })
    expect(buildTimeline(bf, bf.targets[0]!, NY, TODAY)).toEqual([
      { title: 'Created', meta: 'Nov 14, 1:05 PM · Maya Rahman', tone: 'done' },
      { title: 'Queued', meta: 'Nov 20, 9:59:30 AM', tone: 'done' },
      { title: 'Fetched file from Google Drive', meta: '10:00:02 AM · streamed, not stored', tone: 'done' },
      { title: 'Uploading to Instagram', meta: '10:00:20 AM', tone: 'info' },
      { title: 'Cancelled', meta: 'Just now · Maya Rahman', tone: 'done' },
    ])
    const cancelledScheduled = { ...studio.targets[1]!, status: 'cancelled' as const, cancelledFrom: 'scheduled' as const }
    expect(buildTimeline(studio, cancelledScheduled, NY, TODAY)).toEqual([
      { title: 'Created', meta: 'Nov 20, 10:05 AM · Maya Rahman', tone: 'done' },
      { title: 'Cancelled', meta: 'Just now · Maya Rahman', tone: 'done' },
    ])
  })
})
