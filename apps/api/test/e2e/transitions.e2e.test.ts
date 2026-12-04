/**
 * TargetTransitionsService + PublishScheduler against this run's database and queues (DESIGN §7.3–§7.4).
 * Uses `_fx_` fixture rows so it does not depend on the canonical posts seed.
 */
import { jobError, type CalendarPost } from '@smm/shared'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PeriodicSchedulers } from '../../src/infra/queue/periodic-schedulers.service.js'
import { QUEUES, type Queues } from '../../src/infra/queue/queue.module.js'
import { JOB, QUEUE, REDIS_KEY } from '../../src/infra/queue/queue-names.js'
import { REDIS } from '../../src/infra/queue/redis.provider.js'
import { PublishScheduler } from '../../src/modules/publishing/core/publish-scheduler.service.js'
import { TargetTransitionsService } from '../../src/modules/publishing/core/target-transitions.service.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import { ctxFor } from '../helpers/db.js'
import { fixtureAccount, fixturePost } from '../helpers/fixtures.js'
import type { Redis } from 'ioredis'

// Producers only — no worker consumes the jobs armed here, so states stay where the transitions put them.
vi.hoisted(() => {
  process.env.APP_ROLE = 'api'
})

let e2e: E2E
let tx: TargetTransitionsService
let queues: Queues
let redis: Redis
const ctx = ctxFor('usr_maya')
const NOW = new Date('2025-11-21T15:40:00.000Z')
const PAST = new Date('2025-11-20T14:00:00.000Z')
const FUTURE = new Date('2025-11-25T17:00:00.000Z')
const DURATION = jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' })

const target = (id: string) => e2e.prisma.publishTarget.findUniqueOrThrow({ where: { id } })
const job = (platform: 'tiktok' | 'youtube', id: string | null) => (id ? queues[`publish-${platform}`].getJob(id) : Promise.resolve(undefined))

beforeAll(async () => {
  e2e = await bootE2E()
  tx = e2e.get(TargetTransitionsService)
  queues = e2e.get<Queues>(QUEUES)
  redis = e2e.get<Redis>(REDIS)
})
afterAll(async () => {
  await e2e?.close()
})
beforeEach(async () => {
  await e2e.reset()
  await fixtureAccount(e2e.prisma, { id: 'acc_fx_tt', platform: 'tiktok', handle: '@fx.tt' })
  await fixtureAccount(e2e.prisma, { id: 'acc_fx_yt', platform: 'youtube', name: 'Fx Channel', handle: '@fxchannel' })
  await fixturePost(e2e.prisma, {
    id: 'post_fx_a',
    title: 'Fixture A',
    targets: [
      { id: 'job_fx_a1', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'failed', scheduledAt: PAST, error: DURATION },
      { id: 'job_fx_a2', accountId: 'acc_fx_yt', platform: 'youtube', status: 'scheduled', scheduledAt: FUTURE },
      { id: 'job_fx_a3', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'published', scheduledAt: PAST, publishedAt: new Date(PAST.getTime() + 60_000), externalPostId: 'sbx_job_fx_a3' },
    ],
  })
})

describe('retryTargets', () => {
  it('failed → processing (attempt+1, progress 0, retried, error kept) and arms a job now', async () => {
    const out = await tx.retryTargets(ctx, ['job_fx_a2', 'job_fx_a1', 'job_nope', 'job_fx_a3'])
    expect(out).toEqual({ changed: [{ id: 'job_fx_a1', title: 'Fixture A', platform: 'tiktok' }] })
    const t = await target('job_fx_a1')
    expect(t).toMatchObject({ status: 'processing', attempt: 1, progress: 0, retried: true, queueJobId: 't-job_fx_a1-a1-v0-r1' })
    expect(t.error).toEqual(DURATION)
    const j = await job('tiktok', t.queueJobId)
    expect(j?.data).toEqual({ targetId: 'job_fx_a1', attempt: 1, scheduleVersion: 0, armSeq: 1 })
    expect(j?.opts.delay ?? 0).toBe(0)
    expect(await e2e.prisma.targetEvent.count({ where: { targetId: 'job_fx_a1', type: 'retry_requested', actorId: 'usr_maya' } })).toBe(1)
    // Second retry: no longer failed → skipped.
    expect(await tx.retryTargets(ctx, ['job_fx_a1'])).toEqual({ changed: [] })
  })

  it('restricted members only retry accounts they can access', async () => {
    const limited = { ...ctxFor('usr_lena', 'ws_northwind', 'editor'), accessAll: false, accessAccountIds: ['acc_fx_yt'] }
    expect(await tx.retryTargets(limited, ['job_fx_a1'])).toEqual({ changed: [] })
    expect((await target('job_fx_a1')).status).toBe('failed')
  })
})

describe('cancelTargets / restoreTargets', () => {
  it('cancels scheduled + processing (signal) and skips published; restore puts them back', async () => {
    await tx.retryTargets(ctx, ['job_fx_a1']) // processing, armed
    const out = await tx.cancelTargets(ctx, ['job_fx_a1', 'job_fx_a2', 'job_fx_a3'])
    expect(out.changed.map((c) => c.id)).toEqual(['job_fx_a1', 'job_fx_a2'])
    const a1 = await target('job_fx_a1')
    expect(a1).toMatchObject({ status: 'cancelled', cancelledFrom: 'processing', progress: null, queueJobId: null })
    expect(await job('tiktok', 't-job_fx_a1-a1-v0-r1')).toBeUndefined()
    expect(await redis.exists(REDIS_KEY.cancel('job_fx_a1', 1))).toBe(1)
    expect(await target('job_fx_a2')).toMatchObject({ status: 'cancelled', cancelledFrom: 'scheduled' })
    expect((await target('job_fx_a3')).status).toBe('published')

    const restored = await tx.restoreTargets(ctx, ['job_fx_a2', 'job_fx_a1'])
    expect(restored.changed.map((c) => c.id)).toEqual(['job_fx_a2', 'job_fx_a1'])
    const r1 = await target('job_fx_a1')
    expect(r1).toMatchObject({ status: 'processing', attempt: 2, cancelledFrom: null, queueJobId: 't-job_fx_a1-a2-v0-r2' })
    // The cancel flag belongs to attempt 1 only; the restored attempt 2 is not affected by it.
    expect(await redis.exists(REDIS_KEY.cancel('job_fx_a1', 2))).toBe(0)
    expect(await redis.exists(REDIS_KEY.cancel('job_fx_a1', 1))).toBe(1)
    // Future scheduled target under a fixed clock: not armed (the sweep arms it once the dev clock moves).
    expect(await target('job_fx_a2')).toMatchObject({ status: 'scheduled', cancelledFrom: null, queueJobId: null })
  })

  it('a target past the commit point (committedAt / externalPostId) is not cancelled', async () => {
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_a2' }, data: { status: 'processing', externalPostId: 'yt_123' } })
    expect(await tx.cancelTargets(ctx, ['job_fx_a2'])).toEqual({ changed: [] })
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_a2' }, data: { externalPostId: null, committedAt: new Date('2025-11-21T15:39:00Z') } })
    expect(await tx.cancelTargets(ctx, ['job_fx_a2'])).toEqual({ changed: [] })
  })

  it('restricted members: bulk actions skip inaccessible targets', async () => {
    const limited = { ...ctxFor('usr_lena', 'ws_northwind', 'editor'), accessAll: false, accessAccountIds: ['acc_fx_tt'] }
    expect((await tx.cancelTargets(limited, ['job_fx_a1', 'job_fx_a2'])).changed.map((c) => c.id)).toEqual(['job_fx_a1'])
    expect((await target('job_fx_a2')).status).toBe('scheduled')
  })

  it('failed → cancelled → restore back to failed (nothing armed)', async () => {
    await tx.cancelTargets(ctx, ['job_fx_a1'])
    await tx.restoreTargets(ctx, ['job_fx_a1'])
    expect(await target('job_fx_a1')).toMatchObject({ status: 'failed', queueJobId: null, attempt: 0 })
  })
})

describe('reschedulePost', () => {
  it('moves a target by wall clock in the post zone and bumps scheduleVersion', async () => {
    const post = await tx.reschedulePost(ctx, 'post_fx_a', [{ targetId: 'job_fx_a2', at: '2025-11-26T09:30' }])
    expect(post).toMatchObject<Partial<CalendarPost>>({ id: 'post_fx_a', timezone: 'America/New_York (EST)', fileName: 'post_fx_a.mp4', kind: 'video' })
    expect(post.targets.find((t) => t.id === 'job_fx_a2')).toEqual({ id: 'job_fx_a2', accountId: 'acc_fx_yt', platform: 'youtube', handle: 'Fx Channel', status: 'scheduled', at: '2025-11-26T09:30' })
    expect(post.targets.find((t) => t.id === 'job_fx_a1')).toMatchObject({ status: 'failed', error: 'Video exceeds 10 min limit', at: '2025-11-20T09:00' })
    const t = await target('job_fx_a2')
    expect(t.scheduledAt?.toISOString()).toBe('2025-11-26T14:30:00.000Z')
    expect(t.scheduleVersion).toBe(1)
    expect(await e2e.prisma.targetEvent.count({ where: { targetId: 'job_fx_a2', type: 'rescheduled' } })).toBe(1)
  })

  it('a moved failed target becomes scheduled with its error cleared', async () => {
    await tx.reschedulePost(ctx, 'post_fx_a', [{ targetId: 'job_fx_a1', at: '2025-11-24T08:00' }])
    expect(await target('job_fx_a1')).toMatchObject({ status: 'scheduled', error: null, scheduleVersion: 1 })
  })

  it('a zone-only change keeps wall clocks and recomputes instants', async () => {
    await tx.reschedulePost(ctx, 'post_fx_a', [{ targetId: 'job_fx_a2', at: '2025-11-26T09:30' }])
    const post = await tx.reschedulePost(ctx, 'post_fx_a', [], 'UTC')
    expect(post.timezone).toBe('UTC')
    expect(post.targets.find((t) => t.id === 'job_fx_a2')?.at).toBe('2025-11-26T09:30')
    expect((await target('job_fx_a2')).scheduledAt?.toISOString()).toBe('2025-11-26T09:30:00.000Z')
    // the label form is accepted too
    const back = await tx.reschedulePost(ctx, 'post_fx_a', [], 'America/New_York (EST)')
    expect(back.timezone).toBe('America/New_York (EST)')
  })

  it('validates: unknown post 404, foreign target 400, bad time 400, past 422, bad zone 400, nothing movable 409', async () => {
    await expect(tx.reschedulePost(ctx, 'post_nope', [{ targetId: 'x', at: '2025-11-26T09:30' }])).rejects.toMatchObject({ status: 404, message: 'No post with id “post_nope”.' })
    await expect(tx.reschedulePost(ctx, 'post_fx_a', [{ targetId: 'job_other', at: '2025-11-26T09:30' }])).rejects.toMatchObject({ status: 400 })
    await expect(tx.reschedulePost(ctx, 'post_fx_a', [{ targetId: 'job_fx_a2', at: '2025-11-26 09:30' }])).rejects.toMatchObject({ status: 400 })
    await expect(tx.reschedulePost(ctx, 'post_fx_a', [{ targetId: 'job_fx_a2', at: '2025-11-21T10:39' }])).rejects.toMatchObject({ status: 422, code: 'IN_THE_PAST', message: 'Can’t move into the past' })
    await expect(tx.reschedulePost(ctx, 'post_fx_a', [], 'Mars/Olympus')).rejects.toMatchObject({ status: 400 })
    await expect(tx.reschedulePost(ctx, 'post_fx_a', [{ targetId: 'job_fx_a3', at: '2025-11-26T09:30' }])).rejects.toMatchObject({ status: 409, code: 'INVALID_TRANSITION' })
    await fixturePost(e2e.prisma, { id: 'post_fx_gone', targets: [{ id: 'job_fx_g1', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'processing', scheduledAt: PAST, progress: 10 }] })
    await expect(tx.reschedulePost(ctx, 'post_fx_gone', [], 'UTC')).rejects.toMatchObject({ status: 409, message: 'Every target has already gone out' })
    // "now" itself is allowed
    await tx.reschedulePost(ctx, 'post_fx_a', [{ targetId: 'job_fx_a2', at: '2025-11-21T10:40' }])
    expect((await target('job_fx_a2')).scheduledAt?.toISOString()).toBe(NOW.toISOString())
  })

  it('restricted members cannot reschedule posts that touch other accounts', async () => {
    const limited = { ...ctxFor('usr_lena', 'ws_northwind', 'editor'), accessAll: false, accessAccountIds: ['acc_fx_yt'] }
    await expect(tx.reschedulePost(limited, 'post_fx_a', [{ targetId: 'job_fx_a2', at: '2025-11-26T09:30' }])).rejects.toMatchObject({ status: 403, code: 'ACCOUNT_ACCESS_DENIED' })
  })
})

describe('deletePost / restorePost', () => {
  it('soft-deletes without touching statuses, returns the pre-delete record, and restores exactly', async () => {
    await tx.retryTargets(ctx, ['job_fx_a1']) // processing + armed
    const before = await tx.loadPost(ctx, 'post_fx_a')
    const dto = await tx.deletePost(ctx, 'post_fx_a')
    expect(dto.targets.map((t) => [t.id, t.status])).toEqual([
      ['job_fx_a1', 'processing'],
      ['job_fx_a2', 'scheduled'],
      ['job_fx_a3', 'published'],
    ])
    const post = await e2e.prisma.post.findUniqueOrThrow({ where: { id: 'post_fx_a' }, include: { targets: { orderBy: { position: 'asc' } } } })
    expect(post.deletedAt?.toISOString()).toBe(NOW.toISOString())
    expect(post.targets.map((t) => t.status)).toEqual(before.targets.map((t) => t.status))
    expect(post.targets.every((t) => t.queueJobId === null)).toBe(true)
    expect(await redis.exists(REDIS_KEY.cancel('job_fx_a1', 1))).toBe(1)
    await expect(tx.deletePost(ctx, 'post_fx_a')).rejects.toMatchObject({ status: 404 })
    await expect(tx.retryPost(ctx, 'post_fx_a')).rejects.toMatchObject({ status: 404 })

    const restored = await tx.restorePost(ctx, 'post_fx_a')
    expect(restored.targets.map((t) => [t.id, t.status])).toEqual(dto.targets.map((t) => [t.id, t.status]))
    expect(await target('job_fx_a1')).toMatchObject({ status: 'processing', attempt: 2, queueJobId: 't-job_fx_a1-a2-v0-r2' })
    await expect(tx.restorePost(ctx, 'post_fx_a')).rejects.toMatchObject({ status: 409 })
    await expect(tx.restorePost(ctx, 'post_nope')).rejects.toMatchObject({ status: 404 })
  })

  it('restricted members cannot delete a post that touches other accounts', async () => {
    const limited = { ...ctxFor('usr_lena', 'ws_northwind', 'editor'), accessAll: false, accessAccountIds: ['acc_fx_tt'] }
    await expect(tx.deletePost(limited, 'post_fx_a')).rejects.toMatchObject({ status: 403, code: 'ACCOUNT_ACCESS_DENIED' })
  })
})

describe('retryPost / approvePost', () => {
  it('due failed targets go to processing, future ones back to scheduled', async () => {
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_a2' }, data: { status: 'failed', error: jobError('ERR_QUOTA_EXCEEDED', 'youtube') } })
    const post = await tx.retryPost(ctx, 'post_fx_a')
    expect(post.targets.map((t) => [t.id, t.status])).toEqual([
      ['job_fx_a1', 'processing'],
      ['job_fx_a2', 'scheduled'],
      ['job_fx_a3', 'published'],
    ])
    expect(await target('job_fx_a2')).toMatchObject({ error: null, scheduleVersion: 1, queueJobId: null })
    expect((await target('job_fx_a1')).queueJobId).toBe('t-job_fx_a1-a1-v0-r1')
    await expect(tx.retryPost(ctx, 'post_fx_a')).rejects.toMatchObject({ status: 409, code: 'INVALID_TRANSITION' })
  })

  it('approve: timed drafts → scheduled; nothing pending → 409', async () => {
    await fixturePost(e2e.prisma, { id: 'post_fx_d', targets: [{ id: 'job_fx_d1', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'draft', scheduledAt: FUTURE }] })
    const post = await tx.approvePost(ctx, 'post_fx_d')
    expect(post.targets[0]).toMatchObject({ id: 'job_fx_d1', status: 'scheduled' })
    expect((await e2e.prisma.post.findUniqueOrThrow({ where: { id: 'post_fx_d' } })).approvalStatus).toBe('approved')
    await expect(tx.approvePost(ctx, 'post_fx_d')).rejects.toMatchObject({ status: 409 })
  })
})

describe('pause / resume', () => {
  it('account pause/resume flags scheduled targets and re-arms due ones', async () => {
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_a2' }, data: { scheduledAt: new Date('2025-11-21T15:00:00Z') } }) // overdue
    expect(await tx.pauseForAccount('acc_fx_yt', 'usr_maya')).toBe(1)
    expect(await target('job_fx_a2')).toMatchObject({ pausedReason: 'account_disconnected', queueJobId: null })
    expect(await tx.resumeForAccount('acc_fx_yt')).toBe(1)
    expect(await target('job_fx_a2')).toMatchObject({ pausedReason: null, queueJobId: 't-job_fx_a2-a0-v0-r1' })
  })

  it('Drive resume keeps targets of a disconnected account paused for that reason', async () => {
    expect(await tx.pauseForDrive('ws_northwind')).toBeGreaterThanOrEqual(1)
    expect((await target('job_fx_a2')).pausedReason).toBe('drive_disconnected')
    await e2e.prisma.socialAccount.update({ where: { id: 'acc_fx_yt' }, data: { status: 'disconnected' } })
    await tx.resumeForDrive('ws_northwind')
    expect((await target('job_fx_a2')).pausedReason).toBe('account_disconnected')
  })
})

describe('PublishScheduler', () => {
  it('offset clock: arms due-within-24h targets with a delay, leaves farther ones to the sweep', async () => {
    const scheduler = e2e.get(PublishScheduler)
    await e2e.clock.set({ now: NOW, mode: 'offset' })
    const soon = { id: 'job_fx_a2', platform: 'youtube', status: 'scheduled', scheduledAt: new Date(NOW.getTime() + 3_600_000), attempt: 0, scheduleVersion: 0, pausedReason: null }
    const delay = scheduler.armDelay(soon)!
    expect(delay).toBeGreaterThan(3_590_000)
    expect(delay).toBeLessThanOrEqual(3_600_000)
    expect(scheduler.armDelay({ ...soon, scheduledAt: new Date(NOW.getTime() + 25 * 3_600_000) })).toBeNull()
    expect(scheduler.armDelay({ ...soon, pausedReason: 'drive_disconnected' })).toBeNull()
    expect(scheduler.armDelay({ ...soon, status: 'published' })).toBeNull()
    expect(await scheduler.arm(soon)).toBe('t-job_fx_a2-a0-v0-r1')
    expect((await job('youtube', 't-job_fx_a2-a0-v0-r1'))?.opts.attempts).toBe(3)
    await e2e.clock.reset()
  })

  it('every arm is a new job (armSeq), replacing the previous one', async () => {
    const scheduler = e2e.get(PublishScheduler)
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_a2' }, data: { scheduledAt: new Date('2025-11-21T15:00:00Z') } })
    const first = await scheduler.arm(await target('job_fx_a2'))
    const second = await scheduler.arm(await target('job_fx_a2'))
    expect([first, second]).toEqual(['t-job_fx_a2-a0-v0-r1', 't-job_fx_a2-a0-v0-r2'])
    expect(await job('youtube', first)).toBeUndefined()
    expect((await job('youtube', second))?.data).toMatchObject({ armSeq: 2 })
    expect((await target('job_fx_a2')).queueJobId).toBe(second)
  })

  it('rearmDue arms targets that became due when the dev clock moved', async () => {
    const scheduler = e2e.get(PublishScheduler)
    expect(await scheduler.rearmDue()).toBe(0)
    await e2e.clock.set({ now: new Date('2025-11-25T17:05:00Z') })
    // The canonical seed also has scheduled targets due by this point; this fixture must be among them.
    expect(await scheduler.rearmDue()).toBeGreaterThan(0)
    expect((await target('job_fx_a2')).queueJobId).toBe('t-job_fx_a2-a0-v0-r1')
    await e2e.clock.reset()
  })
})

describe('GET /api/calendar/occupancy', () => {
  it('one entry per post per day (earliest target minute, workspace zone), cancelled/deleted ignored', async () => {
    await fixturePost(e2e.prisma, {
      id: 'post_fx_occ',
      targets: [
        { id: 'job_fx_o1', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'scheduled', scheduledAt: new Date('2025-11-27T17:30:00Z') },
        { id: 'job_fx_o2', accountId: 'acc_fx_yt', platform: 'youtube', status: 'scheduled', scheduledAt: new Date('2025-11-27T17:45:00Z') },
      ],
    })
    await fixturePost(e2e.prisma, { id: 'post_fx_occ_c', targets: [{ id: 'job_fx_o3', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'cancelled', scheduledAt: new Date('2025-11-27T20:00:00Z') }] })
    await fixturePost(e2e.prisma, { id: 'post_fx_occ_d', deletedAt: NOW, targets: [{ id: 'job_fx_o4', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'scheduled', scheduledAt: new Date('2025-11-27T21:00:00Z') }] })
    const maya = await e2e.login()
    const res = await maya.get('/api/calendar/occupancy?from=2025-11-24&to=2025-11-30')
    expect(res.status).toBe(200)
    // Include the canonical posts already in this range, plus the unscheduled fixture post once at its earliest time.
    expect(res.body).toEqual({
      '2025-11-24': [600],
      '2025-11-25': [720, 990],
      '2025-11-26': [495, 540],
      '2025-11-27': [750, 750],
      '2025-11-28': [1080],
      '2025-11-29': [600],
      '2025-11-30': [990],
    })
    expect((await maya.get('/api/calendar/occupancy?from=2025-11-30&to=2025-11-24')).status).toBe(400)
    expect((await maya.get('/api/calendar/occupancy?from=2025-10-01&to=2025-12-31')).status).toBe(400)
    expect((await maya.get('/api/calendar/occupancy?from=2025-11-24')).status).toBe(400)
  })
})

describe('POST /api/dev/clock wakes due targets', () => {
  it('moving the clock past a scheduled time arms its job', async () => {
    const maya = await e2e.login()
    const res = await maya.post('/api/dev/clock', { now: '2025-11-25T17:01:00.000Z' })
    expect(res.status).toBe(200)
    expect((await target('job_fx_a2')).queueJobId).toBe('t-job_fx_a2-a0-v0-r1')
    await e2e.clock.reset()
  })
})

describe('worker commit point (REVIEW F4 / W5-1)', () => {
  const run = async (id: string) => {
    const t = await target(id)
    return { targetId: id, attempt: t.attempt, armSeq: t.armSeq }
  }

  it('commit wins over a later cancel; a second run of the same attempt resumes', async () => {
    await tx.retryTargets(ctx, ['job_fx_a1']) // processing, attempt 1, armSeq 1
    const r = await run('job_fx_a1')
    expect(await tx.commitPoint(r, { publishId: 'v_pub_1' })).toBe('commit')
    expect(await target('job_fx_a1')).toMatchObject({ committedAt: NOW, providerState: { publishId: 'v_pub_1' } })
    expect(await tx.cancelTargets(ctx, ['job_fx_a1'])).toEqual({ changed: [] })
    expect(await tx.commitPoint(r)).toBe('resume')
    expect(await e2e.prisma.targetEvent.count({ where: { targetId: 'job_fx_a1', type: 'committed' } })).toBe(1)
  })

  it('cancel wins over a later commit; stale armSeq and deleted posts are lost', async () => {
    await tx.retryTargets(ctx, ['job_fx_a1'])
    const r = await run('job_fx_a1')
    expect(await tx.commitPoint({ ...r, armSeq: r.armSeq - 1 })).toBe('lost')
    await tx.cancelTargets(ctx, ['job_fx_a1'])
    expect(await tx.commitPoint(r)).toBe('lost')
    await tx.restoreTargets(ctx, ['job_fx_a1'])
    await tx.deletePost(ctx, 'post_fx_a')
    expect(await tx.commitPoint(await run('job_fx_a1'))).toBe('lost')
    expect((await target('job_fx_a1')).committedAt).toBeNull()
  })

  it('markPublished: processing → published; a cancelled target the platform accepted is published too', async () => {
    await tx.retryTargets(ctx, ['job_fx_a1'])
    expect(await tx.markPublished({ targetId: 'job_fx_a1', attempt: 1 }, { externalPostId: 'tt_1', externalUrl: 'https://tiktok.test/1' })).toBe('processing')
    expect(await target('job_fx_a1')).toMatchObject({ status: 'published', publishedAt: NOW, externalPostId: 'tt_1', progress: null, committedAt: null })
    expect(await tx.markPublished({ targetId: 'job_fx_a1', attempt: 1 }, { externalPostId: 'tt_1' })).toBeNull()

    await tx.cancelTargets(ctx, ['job_fx_a2'])
    expect(await tx.markPublished({ targetId: 'job_fx_a2', attempt: 0 }, { externalPostId: 'yt_9' })).toBe('cancelled')
    expect(await target('job_fx_a2')).toMatchObject({ status: 'published', cancelledFrom: null, externalPostId: 'yt_9' })
    expect(await e2e.prisma.targetEvent.findFirst({ where: { targetId: 'job_fx_a2', type: 'published_after_cancel' } })).toMatchObject({ meta: { from: 'cancelled' } })
  })

  it('retry skips a failed target whose platform post exists and clears a stale commit point', async () => {
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_a1' }, data: { externalPostId: 'tt_live' } })
    expect(await tx.retryTargets(ctx, ['job_fx_a1'])).toEqual({ changed: [] })
    await expect(tx.retryPost(ctx, 'post_fx_a')).rejects.toMatchObject({ status: 409 })
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_a1' }, data: { externalPostId: null, committedAt: PAST } })
    expect((await tx.retryTargets(ctx, ['job_fx_a1'])).changed).toHaveLength(1)
    expect((await target('job_fx_a1')).committedAt).toBeNull()
  })
})

describe('PeriodicSchedulers (REVIEW F12)', () => {
  it('fixed clock: only the sweep registers; others are removed instead', async () => {
    const schedulers = e2e.get(PeriodicSchedulers)
    expect(await schedulers.upsert(QUEUE.scheduler, JOB.sweep, { every: 60_000 }, { name: JOB.sweep })).toBe(true)
    expect(await schedulers.upsert(QUEUE.scheduler, JOB.insightsSync, { every: 6 * 3_600_000 }, { name: JOB.insightsSync })).toBe(false)
    const ids = (await queues[QUEUE.scheduler].getJobSchedulers()).map((j) => j.key)
    expect(ids).toEqual([JOB.sweep])
    await e2e.clock.set({ now: NOW, mode: 'offset' })
    expect(schedulers.allowed(JOB.insightsSync)).toBe(true)
    await e2e.clock.reset()
    await queues[QUEUE.scheduler].removeJobScheduler(JOB.sweep)
  })
})

describe('schema invariants (REVIEW F18)', () => {
  it('a target cannot point at a post or account of another workspace', async () => {
    await expect(
      fixturePost(e2e.prisma, { id: 'post_fx_cross', workspaceId: 'ws_other', createdById: 'usr_other', targets: [{ id: 'job_fx_cross', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'draft' }] }),
    ).rejects.toThrow(/not in workspace/)
    await expect(e2e.prisma.publishTarget.update({ where: { id: 'job_fx_a2' }, data: { workspaceId: 'ws_other' } })).rejects.toThrow(/differs from its post/)
  })

  it('account positions are unique per workspace', async () => {
    const { position } = await e2e.prisma.socialAccount.findUniqueOrThrow({ where: { id: 'acc_fx_tt' } })
    await expect(fixtureAccount(e2e.prisma, { id: 'acc_fx_dup', platform: 'tiktok' })).resolves.toMatchObject({ position: position + 2 })
    await expect(e2e.prisma.socialAccount.update({ where: { id: 'acc_fx_dup' }, data: { position } })).rejects.toMatchObject({ code: 'P2002' })
  })
})
