import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DraftShape } from '@smm/shared/create-post'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'

vi.hoisted(() => { process.env.APP_ROLE = 'api' })

let e2e: E2E
let maya: TestClient

beforeAll(async () => {
  e2e = await bootE2E()
  maya = await e2e.login('usr_maya')
})
afterAll(async () => { await e2e?.close() })

describe('full-stack publishing flow', () => {
  it('keeps Create Post, Calendar, Monitoring, Overview, Drive and Session in sync', async () => {
    const draftResponse = await maya.get('/api/drafts/current')
    expect(draftResponse.status).toBe(200)
    const draft: DraftShape = {
      mediaIds: draftResponse.body.mediaIds,
      targetIds: draftResponse.body.targetIds,
      caption: draftResponse.body.caption,
      settings: draftResponse.body.settings,
      schedule: {
        mode: 'schedule',
        date: '2025-11-27',
        minutes: 18 * 60,
        timezone: 'America/New_York',
        stagger: true,
        offsets: { acc_ig_studio: 0, acc_tt_studio: 0, acc_yt_studio: 15, acc_fb_studio: 60 },
      },
      visited: draftResponse.body.visited,
    }

    const [overviewBefore, driveBefore, sessionBefore, calendarBefore, monitoringBefore] = await Promise.all([
      maya.get('/api/overview'),
      maya.get('/api/drive'),
      maya.get('/api/session'),
      maya.get('/api/calendar/posts?month=2025-11'),
      maya.get('/api/monitoring/jobs'),
    ])
    expect(overviewBefore.status).toBe(200)
    expect(driveBefore.status).toBe(200)
    expect(sessionBefore.status).toBe(200)
    expect(calendarBefore.status).toBe(200)
    expect(monitoringBefore.status).toBe(200)

    const created = await maya.post('/api/posts').set('Idempotency-Key', 'full-stack-publish-check').send({ draft, mode: 'schedule' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    expect(created.body.jobs).toHaveLength(4)
    const newPostId = (await e2e.prisma.publishTarget.findUniqueOrThrow({ where: { id: created.body.jobs[0].id }, select: { postId: true } })).postId

    const [overviewAfter, driveAfter, sessionAfter, calendarAfter, monitoringAfter, detail] = await Promise.all([
      maya.get('/api/overview'),
      maya.get('/api/drive'),
      maya.get('/api/session'),
      maya.get('/api/calendar/posts?month=2025-11'),
      maya.get('/api/monitoring/jobs'),
      maya.get(`/api/monitoring/jobs/${created.body.jobs[0].id}`),
    ])
    expect(overviewAfter.body.metrics.scheduled.value).toBe(overviewBefore.body.metrics.scheduled.value + 4)
    expect(driveAfter.body.scheduledPosts).toBe(driveBefore.body.scheduledPosts + 1)
    expect(sessionAfter.body.failedJobs).toBe(sessionBefore.body.failedJobs)
    expect(calendarAfter.body.flatMap((post: { id: string }) => post.id).filter((id: string) => id === newPostId)).toHaveLength(1)
    expect(monitoringAfter.body.counts.all).toBe(monitoringBefore.body.counts.all + 4)
    expect(detail.status).toBe(200)
    expect(detail.body.post.id).toBe(newPostId)
    expect(detail.body.post.targets.map((target: { status: string }) => target.status)).toEqual(['scheduled', 'scheduled', 'scheduled', 'scheduled'])

    const deleted = await maya.delete(`/api/posts/${newPostId}`)
    expect(deleted.status).toBe(200)
    const [overviewDeleted, driveDeleted, calendarDeleted, monitoringDeleted, missingDetail] = await Promise.all([
      maya.get('/api/overview'),
      maya.get('/api/drive'),
      maya.get('/api/calendar/posts?month=2025-11'),
      maya.get('/api/monitoring/jobs'),
      maya.get(`/api/monitoring/jobs/${created.body.jobs[0].id}`),
    ])
    expect(overviewDeleted.body.metrics.scheduled.value).toBe(overviewBefore.body.metrics.scheduled.value)
    expect(driveDeleted.body.scheduledPosts).toBe(driveBefore.body.scheduledPosts)
    expect(calendarDeleted.body.some((post: { id: string }) => post.id === newPostId)).toBe(false)
    expect(monitoringDeleted.body.counts.all).toBe(monitoringBefore.body.counts.all)
    expect(missingDetail.status).toBe(404)
  })
})
