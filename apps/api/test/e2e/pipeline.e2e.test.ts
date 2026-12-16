/**
 * Publishing pipeline (DESIGN §7, W5 acceptance) against this run's own database, Redis namespace and BullMQ workers
 * (`APP_ROLE=all`, sandbox providers, fixed clock). Uses the canonical seed for the acceptance jobs and `_fx_`
 * fixtures for cancel / recovery / stale-job cases.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { jobError, PLATFORMS, type Outcome } from '@smm/shared'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { QUEUES, type Queues } from '../../src/infra/queue/queue.module.js'
import { JOB, publishQueueName, type PublishJobData } from '../../src/infra/queue/queue-names.js'
import { PublishScheduler } from '../../src/modules/publishing/core/publish-scheduler.service.js'
import { TargetTransitionsService } from '../../src/modules/publishing/core/target-transitions.service.js'
import { AccountLocks } from '../../src/modules/publishing/pipeline/account-locks.js'
import { SandboxScenarioService } from '../../src/providers/sandbox/scenario.js'
import { TokenService } from '../../src/providers/token.service.js'
import { bootE2E, createTestApp, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'
import { ctxFor } from '../helpers/db.js'
import { fixtureAccount, fixturePost } from '../helpers/fixtures.js'
import { fastUploads, waitForTarget } from '../helpers/queues.js'

const WS = 'ws_northwind'
const NOW = new Date('2025-11-21T15:40:00.000Z')
const AUTUMN_DUE = '2025-11-21T21:30:00.000Z' // Fri 4:30 PM America/New_York — post_autumn (+ post_studio's 12:30 targets)

let e2e: E2E
let client: TestClient
let queues: Queues
let scenario: SandboxScenarioService

const target = (id: string) => e2e.prisma.publishTarget.findUniqueOrThrow({ where: { id } })
/** Event types in write order (a fixed clock stamps them alike; cuid ids are monotonic within the process). */
const events = async (id: string) => (await e2e.prisma.targetEvent.findMany({ where: { targetId: id }, orderBy: [{ at: 'asc' }, { id: 'asc' }] })).map((e) => e.type)
const setClock = async (now: string) => {
  const res = await client.post('/api/dev/clock', { now })
  expect(res.status).toBe(200)
}
const retry = async (id: string) => {
  const res = await client.post('/api/monitoring/jobs/retry', { ids: [id] })
  expect(res.status).toBe(200)
  expect((res.body as Outcome).changed.map((c) => c.id)).toEqual([id])
}

/** Until no publish job is active / waiting / delayed (so the next reset never races a worker). */
async function settle(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let busy = 0
    for (const p of PLATFORMS) {
      const c = await queues[publishQueueName(p)].getJobCounts('active', 'waiting', 'delayed', 'prioritized')
      busy += (c.active ?? 0) + (c.waiting ?? 0) + (c.delayed ?? 0) + (c.prioritized ?? 0)
    }
    if (busy === 0) return
    if (Date.now() > deadline) throw new Error(`publish queues still busy (${busy} jobs)`)
    await sleep(100)
  }
}

/** Polls the targets every 40 ms until every one of them reaches one of `done`; returns every sample. */
async function watch(ids: string[], done: string[], timeoutMs = 30_000) {
  const samples: { id: string; status: string; progress: number | null }[][] = []
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const rows = await e2e.prisma.publishTarget.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, progress: true } })
    samples.push(rows)
    if (rows.every((r) => done.includes(r.status))) return samples
    if (Date.now() > deadline) throw new Error(`targets not done: ${JSON.stringify(rows)}`)
    await sleep(40)
  }
}

/** A fixture account with sealed sandbox tokens (the worker resolves an access token before publishing). */
async function tokenAccount(id: string, platform: 'tiktok' | 'youtube', status: 'connected' | 'disconnected' = 'connected') {
  await fixtureAccount(e2e.prisma, { id, platform, status, handle: `@${id}` })
  await e2e.get(TokenService).storeAccountTokens(id, { accessToken: `sbx_access_${id}`, expiresAt: new Date('2026-01-10T00:00:00Z'), scopes: [] })
}

async function waitJob(queue: string, jobId: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const job = await queues[queue as keyof Queues].getJob(jobId)
    const state = job ? await job.getState() : 'missing'
    if (state === 'completed' || state === 'failed') return { state, returnvalue: job?.returnvalue as unknown }
    if (Date.now() > deadline) throw new Error(`job ${jobId} is ${state}`)
    await sleep(50)
  }
}

beforeAll(async () => {
  e2e = await bootE2E()
  queues = e2e.get<Queues>(QUEUES)
  scenario = e2e.get(SandboxScenarioService)
})
afterAll(async () => {
  await settle().catch(() => undefined)
  await e2e?.close()
})
beforeEach(async () => {
  await e2e.reset()
  client = await e2e.login()
  await fastUploads(e2e.app)
})
afterEach(async () => {
  await settle()
})

describe('scheduled targets go out when the clock passes them', () => {
  it('processing with progress → published, recorded by the commit/publish transitions', { timeout: 60_000 }, async () => {
    await scenario.patch(WS, { uploadMbps: 600 }) // f_autumn (248 MB in the Drive index) ≈ 3.3 s: slow enough to watch
    expect(await target('job_b4f6e0')).toMatchObject({ status: 'scheduled', queueJobId: null })
    await setClock(AUTUMN_DUE)

    const samples = await watch(['job_b4f6e0'], ['published'])
    const progress = samples.flat().filter((s) => s.status === 'processing').map((s) => s.progress ?? 0)
    expect(progress.some((p) => p > 0 && p < 100)).toBe(true)

    const t = await target('job_b4f6e0')
    const account = await e2e.prisma.socialAccount.findUniqueOrThrow({ where: { id: 'acc_ig_studio' } })
    expect(t).toMatchObject({ status: 'published', progress: null, externalPostId: 'sbx_job_b4f6e0', externalUrl: account.profileUrl, committedAt: null, error: null })
    expect(t.publishedAt?.toISOString()).toBe(AUTUMN_DUE)
    // The bytes streamed are the Drive file's (the index is canonical, DESIGN §9.8 #8), not the post's snapshot.
    const file = await e2e.prisma.driveFile.findFirstOrThrow({ where: { driveId: 'f_autumn' } })
    expect(t.bytesTransferred).toBe(file.sizeBytes)
    expect(await events('job_b4f6e0')).toEqual(['created', 'queued', 'fetched', 'uploading', 'committed', 'published'])

    // The API reads the outcome like any other published job.
    const detail = await client.get('/api/monitoring/jobs/job_b4f6e0')
    expect(detail.status).toBe(200)
    expect(JSON.stringify(detail.body)).toContain('"published"')
  })

  it('one upload per account at a time: the second TikTok target waits (delayed, no attempt burned)', { timeout: 60_000 }, async () => {
    await scenario.patch(WS, { uploadMbps: 800 })
    await setClock(AUTUMN_DUE) // job_4d6b08 (12:30) and job_c7a2d8 (4:30) are both on acc_tt_studio
    const samples = await watch(['job_4d6b08', 'job_c7a2d8'], ['published'], 45_000)
    for (const rows of samples) {
      const uploading = rows.filter((r) => r.status === 'processing' && (r.progress ?? 0) > 0)
      expect(uploading.length).toBeLessThanOrEqual(1)
    }
    const done = await queues['publish-tiktok'].getJobs(['completed', 'failed'])
    for (const id of ['job_4d6b08', 'job_c7a2d8']) {
      expect((await target(id)).externalPostId).toBe(`sbx_${id}`)
      // One job per target, finished on its only attempt: waiting for the account never counted as a failure.
      const jobs = done.filter((j) => (j.data as PublishJobData).targetId === id)
      expect(jobs.map((j) => [j.finishedOn ? 'finished' : 'open', j.returnvalue, j.attemptsMade <= 1])).toEqual([['finished', 'published', true]])
    }
    // The account that waited did so as a delayed job (event `queued` once per job, `uploading` once).
    for (const id of ['job_4d6b08', 'job_c7a2d8']) expect((await events(id)).filter((e) => e === 'uploading')).toHaveLength(1)
    expect(await e2e.get(AccountLocks).holder('acc_tt_studio')).toBeNull()
    // The Facebook target due at the same time fails on the seeded revoked permission (written once, with a notification).
    const fb = await waitForTarget(e2e.app, 'job_9a1f33', 'failed', 15_000)
    expect(fb.error).toEqual(jobError('ERR_PERMISSION_REVOKED', 'facebook', { page: 'Northwind Studio' }))
    expect(await e2e.prisma.notification.count({ where: { workspaceId: WS, eventId: 'publish_failed', payload: { path: ['targetId'], equals: 'job_9a1f33' } } })).toBe(1)
  })
})

describe('retrying the seeded failures (sandbox scenario)', () => {
  it('job_8f21c4 (11:02 video on TikTok) fails again with ERR_DURATION_LIMIT, before streaming', { timeout: 30_000 }, async () => {
    const before = await target('job_8f21c4')
    await retry('job_8f21c4')
    const t = await waitForTarget(e2e.app, 'job_8f21c4', 'failed', 15_000)
    expect(t.error).toEqual(jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }))
    expect(t).toMatchObject({ attempt: before.attempt + 1, retried: true, progress: null, externalPostId: null, committedAt: null })
    expect(t.bytesTransferred ?? 0n).toBe(0n)
    expect((await events('job_8f21c4')).slice(-3)).toEqual(['retry_requested', 'queued', 'rejected'])
    const rejected = await e2e.prisma.targetEvent.findFirstOrThrow({ where: { targetId: 'job_8f21c4', type: 'rejected' } })
    expect(rejected.meta).toMatchObject({ code: 'ERR_DURATION_LIMIT', attempt: before.attempt + 1 })
    const count = await client.get('/api/monitoring/jobs/failed-count')
    expect(count.body).toEqual({ count: 3 })
  })

  it('job_7d1049 (YouTube) fails with the quota error until the clock passes 2025-11-22T08:00Z', { timeout: 60_000 }, async () => {
    await retry('job_7d1049')
    expect((await waitForTarget(e2e.app, 'job_7d1049', 'failed', 15_000)).error).toEqual(jobError('ERR_QUOTA_EXCEEDED', 'youtube'))

    await setClock('2025-11-22T07:59:00.000Z')
    await retry('job_7d1049')
    expect((await waitForTarget(e2e.app, 'job_7d1049', 'failed', 15_000)).error).toEqual(jobError('ERR_QUOTA_EXCEEDED', 'youtube'))

    await setClock('2025-11-22T08:01:00.000Z')
    await retry('job_7d1049')
    const t = await waitForTarget(e2e.app, 'job_7d1049', 'published', 30_000)
    expect(t).toMatchObject({ externalPostId: 'sbx_job_7d1049', attempt: 3, progress: null })
    expect(t.publishedAt?.toISOString()).toBe('2025-11-22T08:01:00.000Z')
  })

  it('job_6a9e21 (Facebook) fails while the Page permission is revoked and succeeds after reconnecting acc_fb_studio', { timeout: 60_000 }, async () => {
    await retry('job_6a9e21')
    expect((await waitForTarget(e2e.app, 'job_6a9e21', 'failed', 15_000)).error).toEqual(jobError('ERR_PERMISSION_REVOKED', 'facebook', { page: 'Northwind Studio' }))

    const res = await client.post('/api/accounts/reconnect', { accountIds: ['acc_fb_studio'] })
    expect(res.status).toBe(200)
    const deadline = Date.now() + 15_000
    for (;;) {
      const a = await e2e.prisma.socialAccount.findUniqueOrThrow({ where: { id: 'acc_fb_studio' } })
      if (a.status === 'connected' && !a.reconnecting) break
      if (Date.now() > deadline) throw new Error(`acc_fb_studio is ${a.status}`)
      await sleep(100)
    }
    expect(await scenario.getAccountFlags('acc_fb_studio')).toEqual({})

    await retry('job_6a9e21')
    const t = await waitForTarget(e2e.app, 'job_6a9e21', 'published', 20_000)
    expect(t.externalPostId).toBe('sbx_job_6a9e21')
    expect((await client.get('/api/monitoring/jobs/failed-count')).body).toEqual({ count: 2 })
  })
})

describe('cancel, restore and restart', () => {
  it('cancel during processing ends cancelled (the upload stops); restore runs a new attempt that publishes', { timeout: 60_000 }, async () => {
    await tokenAccount('acc_fx_tt', 'tiktok')
    await fixturePost(e2e.prisma, { id: 'post_fx_cancel', targets: [{ id: 'job_fx_cancel', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'scheduled', scheduledAt: new Date(NOW.getTime() - 60_000) }] })
    await scenario.patch(WS, { uploadMbps: 40 }) // 248 MB ≈ 50 s
    expect(await e2e.get(PublishScheduler).arm(await target('job_fx_cancel'))).toMatch(/^t-job_fx_cancel-a0-v0-r1$/)

    const deadline = Date.now() + 15_000
    while (((await target('job_fx_cancel')).progress ?? 0) < 5) {
      if (Date.now() > deadline) throw new Error('upload did not start')
      await sleep(50)
    }
    const res = await client.post('/api/monitoring/jobs/cancel', { ids: ['job_fx_cancel'] })
    expect((res.body as Outcome).changed.map((c) => c.id)).toEqual(['job_fx_cancel'])

    const ended = await waitJob('publish-tiktok', 't-job_fx_cancel-a0-v0-r1', 10_000)
    expect(ended).toEqual({ state: 'completed', returnvalue: 'cancelled' })
    const t = await target('job_fx_cancel')
    expect(t).toMatchObject({ status: 'cancelled', cancelledFrom: 'processing', progress: null, externalPostId: null, committedAt: null })
    expect(Number(t.bytesTransferred)).toBeLessThan(248_000_000)
    expect(await events('job_fx_cancel')).not.toContain('committed')

    // Restore → processing, attempt 1 (the cancel flag of attempt 0 does not touch it) → published.
    await fastUploads(e2e.app)
    expect((await client.post('/api/monitoring/jobs/restore', { ids: ['job_fx_cancel'] })).status).toBe(200)
    const restored = await waitForTarget(e2e.app, 'job_fx_cancel', 'published', 20_000)
    expect(restored).toMatchObject({ attempt: 1, externalPostId: 'sbx_job_fx_cancel' })
  })

  it('restart recovery re-arms interrupted processing targets; one past the commit point resumes without re-uploading', { timeout: 60_000 }, async () => {
    await tokenAccount('acc_fx_tt', 'tiktok')
    await tokenAccount('acc_fx_yt', 'youtube')
    await fixturePost(e2e.prisma, {
      id: 'post_fx_rec',
      targets: [
        { id: 'job_fx_mid', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'processing', scheduledAt: new Date(NOW.getTime() - 600_000), progress: 40 },
        { id: 'job_fx_com', accountId: 'acc_fx_yt', platform: 'youtube', status: 'processing', scheduledAt: new Date(NOW.getTime() - 600_000), progress: 100 },
      ],
    })
    // As a crashed worker leaves them: the armed job is gone, the second one had passed its commit point.
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_mid' }, data: { attempt: 1, armSeq: 3, queueJobId: 't-job_fx_mid-a1-v0-r3', bytesTransferred: 99_000_000n } })
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_com' }, data: { attempt: 1, armSeq: 2, queueJobId: 't-job_fx_com-a1-v0-r2', committedAt: NOW, bytesTransferred: 248_000_000n } })
    await e2e.prisma.targetEvent.create({ data: { targetId: 'job_fx_com', type: 'committed', at: NOW, meta: { attempt: 1 } } })

    // "Restart": a second app instance boots, and its RecoveryService sweeps (fixed clock → only `sweep` registered).
    const restarted = await createTestApp()
    try {
      const mid = await waitForTarget(e2e.app, 'job_fx_mid', 'published', 20_000)
      expect(mid).toMatchObject({ attempt: 1, externalPostId: 'sbx_job_fx_mid' })
      expect(mid.armSeq).toBeGreaterThan(3)
      const com = await waitForTarget(e2e.app, 'job_fx_com', 'published', 20_000)
      expect(com).toMatchObject({ attempt: 1, externalPostId: 'sbx_job_fx_com', bytesTransferred: 248_000_000n })
      expect(com.armSeq).toBeGreaterThan(2)
      // Resumed past the commit point: no second commit, nothing streamed again, published once.
      const comEvents = await events('job_fx_com')
      expect(comEvents.filter((e) => e === 'committed')).toHaveLength(1)
      expect(comEvents.filter((e) => e === 'published')).toHaveLength(1)
      expect((await queues.scheduler.getJobSchedulers()).map((s) => s.key)).toEqual([JOB.sweep])
      // Frozen seeded snapshots (no armed job) are left alone under the fixed clock.
      expect(await target('job_2e4a71')).toMatchObject({ status: 'processing', progress: 64, queueJobId: null })
    } finally {
      await settle()
      await restarted.close()
    }
  })
})

describe('stale jobs are no-ops (claim matches scheduleVersion, armSeq, live post)', () => {
  it('a delayed job armed before a reschedule, an older arm and a deleted post’s job never touch the target', { timeout: 30_000 }, async () => {
    await tokenAccount('acc_fx_tt', 'tiktok')
    await fixturePost(e2e.prisma, { id: 'post_fx_stale', targets: [{ id: 'job_fx_stale', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'scheduled', scheduledAt: new Date('2025-11-25T17:00:00Z') }] })
    await fixturePost(e2e.prisma, { id: 'post_fx_gone', deletedAt: NOW, targets: [{ id: 'job_fx_gone', accountId: 'acc_fx_tt', platform: 'tiktok', status: 'scheduled', scheduledAt: new Date(NOW.getTime() - 60_000) }] })
    const q = queues['publish-tiktok']
    const add = (id: string, data: PublishJobData, delay = 0) => q.add(JOB.publish, data, { jobId: id, delay, removeOnComplete: false })

    // 1. Delayed job of version 0, then the post is moved (version 1): the old job wakes up and no-ops.
    await add('stale-v0', { targetId: 'job_fx_stale', attempt: 0, scheduleVersion: 0, armSeq: 0 }, 1500)
    await e2e.get(TargetTransitionsService).reschedulePost(ctxFor('usr_maya'), 'post_fx_stale', [{ targetId: 'job_fx_stale', at: '2025-11-26T09:00' }])
    expect(await target('job_fx_stale')).toMatchObject({ status: 'scheduled', scheduleVersion: 1 })
    expect(await waitJob('publish-tiktok', 'stale-v0')).toEqual({ state: 'completed', returnvalue: 'stale' })

    // 2. Right version, superseded arm.
    await e2e.prisma.publishTarget.update({ where: { id: 'job_fx_stale' }, data: { armSeq: 5 } })
    await add('stale-r4', { targetId: 'job_fx_stale', attempt: 0, scheduleVersion: 1, armSeq: 4 })
    expect(await waitJob('publish-tiktok', 'stale-r4')).toEqual({ state: 'completed', returnvalue: 'stale' })

    // 3. Matching job of a deleted post (REVIEW F15): statuses of deleted posts are never touched.
    await add('stale-deleted', { targetId: 'job_fx_gone', attempt: 0, scheduleVersion: 0, armSeq: 0 })
    expect(await waitJob('publish-tiktok', 'stale-deleted')).toEqual({ state: 'completed', returnvalue: 'stale' })

    expect(await target('job_fx_stale')).toMatchObject({ status: 'scheduled', progress: null, committedAt: null, externalPostId: null })
    expect(await target('job_fx_gone')).toMatchObject({ status: 'scheduled', progress: null })
    expect(await events('job_fx_stale')).toEqual(['rescheduled'])
    expect(await events('job_fx_gone')).toEqual([])
  })

  it('a disconnected account pauses its due target instead of publishing (back to scheduled with pausedReason)', { timeout: 30_000 }, async () => {
    await tokenAccount('acc_fx_off', 'tiktok', 'disconnected')
    await fixturePost(e2e.prisma, { id: 'post_fx_off', targets: [{ id: 'job_fx_off', accountId: 'acc_fx_off', platform: 'tiktok', status: 'scheduled', scheduledAt: new Date(NOW.getTime() - 60_000) }] })
    const jobId = await e2e.get(PublishScheduler).arm(await target('job_fx_off'))
    expect(await waitJob('publish-tiktok', jobId!)).toEqual({ state: 'completed', returnvalue: 'paused' })
    expect(await target('job_fx_off')).toMatchObject({ status: 'scheduled', pausedReason: 'account_disconnected', progress: null, queueJobId: null })
    expect((await events('job_fx_off')).slice(-2)).toEqual(['queued', 'paused'])
  })
})
