import type { JobPost, JobTarget } from '@smm/shared'
import { describe, expect, it } from 'vitest'
import { defuseFormula, monitoringCsv } from './export.js'

const NY = 'America/New_York'
const TODAY = '2025-11-21'

const t = (x: Partial<JobTarget> & Pick<JobTarget, 'id' | 'platform' | 'status'>): JobTarget => ({ account: 'acc_x', accountHandle: '@northwind.studio', accountUrl: '', ...x })
const post = (x: Partial<JobPost>): JobPost => ({
  id: 'post_x',
  title: 'Thank you, 10K followers',
  file: 'thank_you_10k_followers.mp4',
  duration: '0:42',
  sizeMb: 100,
  tone: 'ocean',
  day: 21,
  minutes: 540,
  createdAt: 'Nov 19, 11:30 AM',
  createdBy: 'Maya Rahman',
  targets: [],
  scheduledAt: '2025-11-21T14:00:00.000Z',
  createdAtIso: '2025-11-19T16:30:00.000Z',
  ...x,
})

describe('monitoringCsv', () => {
  it('header + mock escaping, no trailing newline', () => {
    const p = post({})
    const csv = monitoringCsv(
      [
        { post: p, target: t({ id: 'job_1', platform: 'instagram', status: 'published', publishedAt: '2025-11-21T14:01:00.000Z' }) },
        { post: p, target: t({ id: 'job_2', platform: 'facebook', status: 'scheduled', accountHandle: 'Northwind Studio' }) },
        { post: post({ title: 'Say "hi"\nthere', scheduledAt: null }), target: t({ id: 'job_3', platform: 'tiktok', status: 'draft' }) },
      ],
      NY,
      TODAY,
    )
    expect(csv.split('\n')[0]).toBe('Job ID,Post,Drive file,Platform,Account,Scheduled,Published at,Status,Error')
    expect(csv).toBe(
      [
        'Job ID,Post,Drive file,Platform,Account,Scheduled,Published at,Status,Error',
        'job_1,"Thank you, 10K followers",thank_you_10k_followers.mp4,Instagram,@northwind.studio,"Today, 9:00 AM","Today, 9:01 AM",Published,',
        'job_2,"Thank you, 10K followers",thank_you_10k_followers.mp4,Facebook,Northwind Studio,"Today, 9:00 AM",,Scheduled,',
        'job_3,"Say ""hi""\nthere",thank_you_10k_followers.mp4,TikTok,@northwind.studio,Not scheduled,,Draft,',
      ].join('\n'),
    )
  })

  it('error column only for failed targets', () => {
    const error = { title: 'x', message: 'Page permission revoked', short: 's', detail: 'd', code: 'ERR_PERMISSION_REVOKED', howToFix: 'h', remedy: 'reconnect' as const }
    const csv = monitoringCsv(
      [
        { post: post({}), target: t({ id: 'job_f', platform: 'facebook', status: 'failed', error }) },
        { post: post({}), target: t({ id: 'job_r', platform: 'facebook', status: 'processing', progress: 0, retried: true, error }) },
      ],
      NY,
      TODAY,
    )
    expect(csv.split('\n').slice(1).map((l) => l.split(',').at(-1))).toEqual(['Page permission revoked', ''])
  })
})

describe('defuseFormula (REVIEW W6-2)', () => {
  it('prefixes cells that a spreadsheet would evaluate', () => {
    expect(['=SUM(A1)', '+1', '-1', '@cmd', '\tx', '\rx'].map(defuseFormula)).toEqual(["'=SUM(A1)", "'+1", "'-1", "'@cmd", "'\tx", "'\rx"])
    expect(['Spring drop teaser', 'Q&A', '10K'].map(defuseFormula)).toEqual(['Spring drop teaser', 'Q&A', '10K'])
  })
})
