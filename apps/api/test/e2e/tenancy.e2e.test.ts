import { jobError } from '@smm/shared'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { TargetTransitionsService } from '../../src/modules/publishing/core/target-transitions.service.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'
import { ctxFor } from '../helpers/db.js'
import { fixturePost } from '../helpers/fixtures.js'

// Producers only: no worker may pick up jobs these tests arm (keeps assertions deterministic once processors exist).
vi.hoisted(() => {
  process.env.APP_ROLE = 'api'
})

let e2e: E2E
let maya: TestClient
let transitions: TargetTransitionsService
const maCtx = ctxFor('usr_maya')

beforeAll(async () => {
  e2e = await bootE2E()
  maya = await e2e.login()
  transitions = e2e.get(TargetTransitionsService)
  await fixturePost(e2e.prisma, {
    id: 'post_fx_other',
    workspaceId: 'ws_other',
    createdById: 'usr_other',
    targets: [{ id: 'job_fx_other', accountId: 'acc_other_tt', platform: 'tiktok', status: 'failed', scheduledAt: new Date('2025-11-20T15:00:00Z'), error: jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }) }],
  })
  await e2e.prisma.invite.create({
    data: { id: 'inv_fx_other', workspaceId: 'ws_other', email: 'x@other.co', role: 'editor', invitedById: 'usr_other', tokenHash: 'fx-other-token-hash' },
  })
})
afterAll(async () => {
  await e2e?.close()
})

describe('tenancy fixture', () => {
  it('the other workspace has its own session view', async () => {
    const olivia = await e2e.login('usr_other')
    const s = (await olivia.get('/api/session')).body
    expect(s.workspace).toMatchObject({ id: 'ws_other', name: 'Other Co', members: 1, connectedAccounts: 1 })
    expect(s.failedJobs).toBe(1)
  })

  it('Maya never counts the other workspace', async () => {
    const s = (await maya.get('/api/session')).body
    expect(s.workspace.id).toBe('ws_northwind')
    const accounts = await e2e.prisma.socialAccount.count({ where: { workspaceId: 'ws_northwind', deletedAt: null } })
    expect(s.workspace.connectedAccounts).toBe(accounts)
  })
})

describe('publishing core never crosses workspaces', () => {
  it('bulk actions skip foreign ids', async () => {
    expect(await transitions.retryTargets(maCtx, ['job_fx_other'])).toEqual({ changed: [] })
    expect(await transitions.cancelTargets(maCtx, ['job_fx_other'])).toEqual({ changed: [] })
    expect(await transitions.restoreTargets(maCtx, ['job_fx_other'])).toEqual({ changed: [] })
    const t = await e2e.prisma.publishTarget.findUniqueOrThrow({ where: { id: 'job_fx_other' } })
    expect(t.status).toBe('failed')
  })

  it('post actions 404 on a foreign post', async () => {
    const calls = [
      () => transitions.reschedulePost(maCtx, 'post_fx_other', [], 'UTC'),
      () => transitions.deletePost(maCtx, 'post_fx_other'),
      () => transitions.restorePost(maCtx, 'post_fx_other'),
      () => transitions.retryPost(maCtx, 'post_fx_other'),
      () => transitions.approvePost(maCtx, 'post_fx_other'),
    ]
    for (const call of calls) await expect(call()).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })
})

/**
 * Every id-taking endpoint answers 404 (never 403) for another workspace's ids. Routes that later packages own
 * are listed too: today they 404 because they don't exist yet; once implemented, this keeps them honest.
 */
describe('HTTP: foreign ids → 404', () => {
  const cases: [method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object][] = [
    ['get', '/api/accounts/acc_other_tt'],
    ['delete', '/api/accounts/connections/acc_other_tt'],
    ['post', '/api/accounts/acc_other_tt/disconnect'],
    ['delete', '/api/accounts/acc_other_tt'],
    ['patch', '/api/posts/post_fx_other/schedule', { changes: [], timezone: 'UTC' }],
    ['delete', '/api/posts/post_fx_other'],
    ['post', '/api/posts/post_fx_other/restore'],
    ['post', '/api/posts/post_fx_other/retry'],
    ['post', '/api/posts/post_fx_other/approve'],
    ['get', '/api/monitoring/jobs/job_fx_other'],
    ['patch', '/api/settings/team/usr_other', { role: 'editor' }],
    ['delete', '/api/settings/team/usr_other'],
    ['post', '/api/settings/team/invites/inv_fx_other/resend'],
    ['get', '/api/settings/team/invites/inv_fx_other/link'],
  ]
  it.each(cases)('%s %s', async (method, path, body) => {
    const res = method === 'get' || method === 'delete' ? await maya[method](path) : await maya[method](path, body)
    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('NOT_FOUND')
  })
})
