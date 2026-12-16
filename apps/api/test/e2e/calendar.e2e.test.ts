import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarPost } from '@smm/shared/calendar'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'

vi.hoisted(() => { process.env.APP_ROLE = 'api' })

let e2e: E2E
let maya: TestClient
let jonas: TestClient

beforeAll(async () => {
  e2e = await bootE2E()
})
afterAll(async () => { await e2e?.close() })
beforeEach(async () => {
  await e2e.reset()
  maya = await e2e.login('usr_maya')
  jonas = await e2e.login('usr_jonas')
})

const postsFor = async (client = maya, month = '2025-11') => {
  const res = await client.get(`/api/calendar/posts?month=${month}`)
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body as CalendarPost[]
}

describe('Calendar (#33–#39)', () => {
  it('serves the canonical monitoring schedule and the empty October grid', async () => {
    const nov = await postsFor()
    const targets = nov.flatMap((post) => post.targets)
    expect(targets).toHaveLength(179)
    expect(Object.fromEntries(['published', 'scheduled', 'processing', 'failed', 'draft'].map((status) => [
      status, targets.filter((target) => target.status === status).length,
    ]))).toEqual({ published: 138, scheduled: 36, processing: 2, failed: 3, draft: 0 })
    const octoberGrid = await postsFor(maya, '2025-10')
    expect(octoberGrid.flatMap((post) => post.targets).every((target) => target.at.slice(0, 10) >= '2025-11-01')).toBe(true)
    expect(nov.find((post) => post.title === 'Autumn lookbook reel')?.targets.length).toBeGreaterThan(0)
  })

  it('validates moves, preserves wall clocks on a zone-only change, and blocks a viewer', async () => {
    const posts = await postsFor()
    const autumn = posts.find((post) => post.title === 'Autumn lookbook reel')!
    const target = autumn.targets.find((row) => row.status === 'scheduled')!
    const past = await maya.patch(`/api/posts/${autumn.id}/schedule`, { changes: [{ targetId: target.id, at: '2025-11-20T15:00' }] })
    expect(past.status).toBe(422)
    expect(past.body.error.code).toBe('IN_THE_PAST')

    const denied = await jonas.patch(`/api/posts/${autumn.id}/schedule`, { changes: [] , timezone: 'UTC' })
    expect(denied.status).toBe(403)

    const changeZone = await maya.patch(`/api/posts/${autumn.id}/schedule`, { changes: [], timezone: 'UTC' })
    expect(changeZone.status, JSON.stringify(changeZone.body)).toBe(200)
    expect(changeZone.body.timezone).toBe('UTC')
    expect(changeZone.body.targets.find((row: CalendarPost['targets'][number]) => row.id === target.id).at).toBe(target.at)
  })

  it('deletes and restores the full post, then returns a pending retry after the wait limit', async () => {
    const original = (await postsFor()).find((post) => post.id === 'post_spring')!
    const deleted = await maya.delete(`/api/posts/${original.id}`)
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200)
    expect(deleted.body).toEqual(original)
    const restored = await maya.post(`/api/posts/${original.id}/restore`)
    expect(restored.status, JSON.stringify(restored.body)).toBe(200)
    expect(restored.body).toEqual(original)

    const retry = await maya.post(`/api/posts/${original.id}/retry?wait=true`)
    expect(retry.status, JSON.stringify(retry.body)).toBe(200)
    expect(retry.body.pending).toBe(true)
    expect(retry.body.targets.some((target: CalendarPost['targets'][number]) => target.status === 'processing')).toBe(true)
  }, 30_000)

  it('enforces editor permissions on post actions', async () => {
    const post = (await postsFor()).find((row) => row.id === 'post_spring')!
    expect((await jonas.delete(`/api/posts/${post.id}`)).status).toBe(403)
    expect((await jonas.post(`/api/posts/${post.id}/restore`)).status).toBe(403)
  })
})
