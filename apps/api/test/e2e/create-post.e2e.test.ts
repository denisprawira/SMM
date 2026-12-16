import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { DraftShape, ScheduleResult } from '@smm/shared/create-post'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { signMediaToken } from '../../src/modules/drive/media-token.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'

let uploadDir: string

vi.hoisted(() => { process.env.APP_ROLE = 'api' })

let e2e: E2E
let maya: TestClient
let jonas: TestClient

beforeAll(async () => {
  uploadDir = await mkdtemp(path.join(os.tmpdir(), 'relay-e2e-uploads-'))
  process.env.LOCAL_UPLOADS_DIR = uploadDir
  e2e = await bootE2E()
})
afterAll(async () => {
  await e2e?.close()
  await rm(uploadDir, { recursive: true, force: true })
})
beforeEach(async () => {
  await e2e.reset()
  maya = await e2e.login('usr_maya')
  jonas = await e2e.login('usr_jonas')
})

async function seededDraft(client = maya) {
  const res = await client.get('/api/drafts/current')
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  const value = res.body
  const draft: DraftShape = {
    mediaIds: value.mediaIds,
    targetIds: value.targetIds,
    caption: value.caption,
    settings: value.settings,
    schedule: value.schedule,
    visited: value.visited,
  }
  return { dto: value, draft }
}

function scheduledBody(draft: DraftShape) {
  return {
    ...draft,
    schedule: {
      mode: 'schedule' as const,
      date: '2025-11-27',
      minutes: 18 * 60,
      timezone: 'America/New_York',
      stagger: true,
      offsets: { acc_ig_studio: 0, acc_tt_studio: 0, acc_yt_studio: 15, acc_fb_studio: 60 },
    },
  }
}

describe('Create Post (#40–#42)', () => {
  it('hydrates and persists Maya’s draft without UI-only flags', async () => {
    const { dto, draft } = await seededDraft()
    expect(dto).toMatchObject({ mediaIds: ['f_autumn'], targetIds: ['acc_ig_studio', 'acc_tt_studio', 'acc_yt_studio', 'acc_fb_studio'], showErrors: false, touched: true })
    expect(draft.schedule).toBeNull()

    const saved = await maya.put('/api/drafts/current', { draft: { ...draft, caption: 'Saved from the API' } })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body.ok).toBe(true)
    expect((await seededDraft()).dto.caption).toBe('Saved from the API')
    expect((await seededDraft()).dto).toMatchObject({ showErrors: false, touched: true })
  })

  it('returns next best times and canonical spacing occupancy', async () => {
    const best = await maya.get('/api/analytics/best-times?limit=3')
    expect(best.status).toBe(200)
    expect(best.body[0]).toEqual({ date: '2025-11-27', minutes: 1080, label: 'Thu 6:00 PM' })
    const occupancy = await maya.get('/api/calendar/occupancy?from=2025-11-27&to=2025-11-27')
    expect(occupancy.status).toBe(200)
    expect(occupancy.body).toEqual({ '2025-11-27': [750] })
  })

  it('creates one idempotent publish target per account at the requested staggered instants', async () => {
    const { draft } = await seededDraft()
    const body = { draft: scheduledBody(draft), mode: 'schedule' }
    const before = await e2e.prisma.post.count({ where: { workspaceId: 'ws_northwind' } })
    const first = await maya.post('/api/posts').set('Idempotency-Key', 'create-post-schedule-e2e').send(body)
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    const result = first.body as ScheduleResult
    expect(result.title).toBe('Autumn lookbook reel')
    expect(result.mode).toBe('schedule')
    expect(result.jobs.map((job) => [job.accountId, job.at])).toEqual([
      ['acc_ig_studio', '2025-11-27T23:00:00.000Z'],
      ['acc_tt_studio', '2025-11-27T23:00:00.000Z'],
      ['acc_yt_studio', '2025-11-27T23:15:00.000Z'],
      ['acc_fb_studio', '2025-11-28T00:00:00.000Z'],
    ])
    const duplicate = await maya.post('/api/posts').set('Idempotency-Key', 'create-post-schedule-e2e').send(body)
    expect(duplicate.status).toBe(201)
    expect(duplicate.body.jobs.map((job: { id: string }) => job.id)).toEqual(result.jobs.map((job) => job.id))
    expect(await e2e.prisma.post.count({ where: { workspaceId: 'ws_northwind' } })).toBe(before + 1)
    expect(await e2e.prisma.publishTarget.count({ where: { id: { in: result.jobs.map((job) => job.id) } } })).toBe(4)
    const createdTargets = await e2e.prisma.publishTarget.findMany({ where: { id: { in: result.jobs.map((job) => job.id) } }, select: { postId: true } })
    expect(new Set(createdTargets.map((target) => target.postId)).size).toBe(1)
    expect((await seededDraft()).dto).toMatchObject({ mediaIds: [], targetIds: [], touched: false })
  })

  it('publish now records now as the target time and starts processing', async () => {
    const { draft } = await seededDraft()
    const nowDraft = { ...draft, schedule: { ...scheduledBody(draft).schedule, mode: 'now' as const } }
    const res = await maya.post('/api/posts').set('Idempotency-Key', 'create-post-now-e2e').send({ draft: nowDraft, mode: 'now' })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const targetIds = res.body.jobs.map((job: { id: string }) => job.id)
    const rows = await e2e.prisma.publishTarget.findMany({ where: { id: { in: targetIds } }, select: { status: true, scheduledAt: true } })
    expect(rows).toHaveLength(4)
    expect(rows.every((row) => row.status === 'processing' && row.scheduledAt?.getTime() === Date.parse('2025-11-21T15:40:00.000Z'))).toBe(true)
  })

  it('rejects past schedules, missing Drive files, incompatible targets, and viewers', async () => {
    const { draft } = await seededDraft()
    const pastBody = { draft: { ...scheduledBody(draft), schedule: { ...scheduledBody(draft).schedule, date: '2025-11-20' } }, mode: 'schedule' }
    const past = await maya.post('/api/posts').set('Idempotency-Key', 'create-post-past-e2e').send(pastBody)
    expect(past.status).toBe(422)
    expect(past.body.error.code).toBe('IN_THE_PAST')

    const missing = await maya.post('/api/posts').set('Idempotency-Key', 'create-post-file-e2e').send({ draft: { ...scheduledBody(draft), mediaIds: ['missing_drive_file'] }, mode: 'schedule' })
    expect(missing.status).toBe(422)
    expect(missing.body.error.code).toBe('FILE_NOT_IN_DRIVE')

    const incompatibleDraft = scheduledBody(draft)
    const incompatible = await maya.post('/api/posts').set('Idempotency-Key', 'create-post-platform-e2e').send({
      draft: { ...incompatibleDraft, mediaIds: ['f_founders'], targetIds: ['acc_tt_studio'], settings: { acc_tt_studio: incompatibleDraft.settings.acc_tt_studio } },
      mode: 'schedule',
    })
    expect(incompatible.status).toBe(422)
    expect(incompatible.body.error.details.targets[0].accountId).toBe('acc_tt_studio')

    expect((await jonas.get('/api/drafts/current')).status).toBe(403)
  })

  it('uploads local video + thumbnail, schedules without Drive, streams via media proxy, and deletes', async () => {
    const videoBytes = Buffer.from('0123456789abcdef-fake-mp4-stream')
    const uploaded = await maya
      .post('/api/local-media')
      .set('Content-Type', 'video/mp4')
      .set('X-File-Name', encodeURIComponent('clip from phone.mp4'))
      .set('X-Media-Width', '1080')
      .set('X-Media-Height', '1920')
      .set('X-Media-Duration-Sec', '14')
      .send(videoBytes)
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201)
    expect(uploaded.body).toMatchObject({
      name: 'clip from phone.mp4',
      kind: 'video',
      source: 'local',
      width: 1080,
      height: 1920,
      durationSec: 14,
      format: 'MP4',
    })
    const localId = uploaded.body.id as string
    expect(localId.startsWith('loc_')).toBe(true)

    const thumbBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    const withThumb = await maya
      .post(`/api/local-media/${localId}/thumbnail`)
      .set('Content-Type', 'image/jpeg')
      .send(thumbBytes)
    expect(withThumb.status, JSON.stringify(withThumb.body)).toBe(201)
    expect(withThumb.body.thumbnailUrl).toBe(`/api/local-media/${localId}/thumbnail`)

    const fetchedThumb = await maya.get(`/api/local-media/${localId}/thumbnail`)
    expect(fetchedThumb.status).toBe(200)
    expect(fetchedThumb.headers['content-type']).toContain('image/jpeg')
    expect(Buffer.from(fetchedThumb.body)).toEqual(thumbBytes)

    const listed = await maya.get('/api/local-media')
    expect(listed.status).toBe(200)
    expect(listed.body.some((f: { id: string }) => f.id === localId)).toBe(true)

    // Disconnect Drive and verify scheduling a post with local media still works.
    await e2e.prisma.driveConnection.updateMany({ where: { workspaceId: 'ws_northwind' }, data: { connected: false } })
    const { draft } = await seededDraft()
    const created = await maya
      .post('/api/posts')
      .set('Idempotency-Key', 'create-post-local-now-e2e')
      .send({ draft: { ...draft, mediaIds: [localId], targetIds: ['acc_ig_studio'], schedule: { ...scheduledBody(draft).schedule, mode: 'now' } }, mode: 'now' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const targetId = created.body.jobs[0].id as string

    const token = signMediaToken(process.env.MEDIA_PROXY_SECRET!, {
      ws: 'ws_northwind',
      fileId: localId,
      targetId,
      exp: e2e.clock.nowMs() + 60_000,
    })
    const proxied = await e2e.anon.get(`/api/media/${token}`).set('Range', 'bytes=0-9')
    expect(proxied.status).toBe(206)
    expect(proxied.headers['content-range']).toBe(`bytes 0-9/${videoBytes.length}`)
    expect(Buffer.from(proxied.text ?? proxied.body)).toEqual(videoBytes.subarray(0, 10))

    const removed = await maya.delete(`/api/local-media/${localId}`)
    expect(removed.status).toBe(204)
    expect((await maya.get('/api/local-media')).body.some((f: { id: string }) => f.id === localId)).toBe(false)
  })
})
