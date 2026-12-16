import { ClockInfoSchema, SandboxScenarioSchema, SessionSchema } from '@smm/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'

let e2e: E2E
let maya: TestClient
beforeAll(async () => {
  e2e = await bootE2E()
  maya = await e2e.login()
})
afterAll(async () => {
  await e2e?.close()
})

describe('GET /api/session', () => {
  it('returns the seed session (shape + identity figures)', async () => {
    const res = await maya.get('/api/session')
    expect(res.status).toBe(200)
    const s = SessionSchema.parse(res.body)
    expect(s.user).toEqual({ id: 'usr_maya', firstName: 'Maya', name: 'Maya Rahman', initials: 'MR', email: 'maya@northwind.studio' })
    expect(s.workspace).toMatchObject({ id: 'ws_northwind', name: 'Northwind Studio', initial: 'N', plan: 'Pro plan', members: 5, timeZone: 'America/New_York', weekStart: 'monday', stagger: true })
    expect(s.role).toBe('owner')
    expect(s.providerMode).toBe('sandbox')
    expect(s.clock).toEqual({ now: '2025-11-21T15:40:00.000Z', nowMs: Date.parse('2025-11-21T15:40:00.000Z'), today: '2025-11-21', timeZone: 'America/New_York', mode: 'fixed', frozen: true })
    // The 9 canonical accounts are seeded by the foundation; Drive and failed jobs (3) come from later packages' seeds.
    expect(s.workspace.connectedAccounts).toBe(9)
    expect(s.failedJobs).toBeGreaterThanOrEqual(0)
  })

  it('removed members and pending invites are not counted', async () => {
    expect(await e2e.prisma.membership.count({ where: { workspaceId: 'ws_northwind' } })).toBe(6)
    expect(await e2e.prisma.invite.count({ where: { workspaceId: 'ws_northwind' } })).toBe(1)
    expect((await maya.get('/api/session')).body.workspace.members).toBe(5)
  })

  it('drive block reflects the connection row (none → disconnected, zeros)', async () => {
    const conn = await e2e.prisma.driveConnection.findUnique({ where: { workspaceId: 'ws_northwind' } })
    const s = SessionSchema.parse((await maya.get('/api/session')).body)
    if (!conn) expect(s.drive).toEqual({ email: '', usedTb: 0, totalTb: 0, connected: false })
    else expect(s.drive.email).toBe(conn.googleEmail)
  })

  it('counts failed targets of non-deleted posts only', async () => {
    await e2e.prisma.socialAccount.create({ data: { id: 'acc_fx_sess', workspaceId: 'ws_northwind', platform: 'tiktok', name: 'Fx', handle: '@fx', initials: 'FX', accountType: 'Business', status: 'connected', position: 99 } })
    const before = (await maya.get('/api/session')).body.failedJobs as number
    for (const [i, deleted] of [false, true].entries()) {
      await e2e.prisma.post.create({
        data: {
          id: `post_fx_sess_${i}`,
          workspaceId: 'ws_northwind',
          title: 'Fixture',
          tone: 'ocean',
          timezone: 'America/New_York',
          createdById: 'usr_maya',
          deletedAt: deleted ? new Date('2025-11-21T15:00:00Z') : null,
          targets: { create: { id: `job_fx_sess_${i}`, workspaceId: 'ws_northwind', accountId: 'acc_fx_sess', platform: 'tiktok', position: 0, status: 'failed' } },
        },
      })
    }
    expect((await maya.get('/api/session')).body.failedJobs).toBe(before + 1)
  })

  it('role is per user', async () => {
    for (const [id, role] of [['usr_lena', 'editor'], ['usr_sam', 'admin'], ['usr_priya', 'contributor'], ['usr_jonas', 'viewer']] as const) {
      const client = await e2e.login(id)
      expect((await client.get('/api/session')).body.role).toBe(role)
    }
  })
})

describe('canonical seed (foundation)', () => {
  it('9 accounts in mock order with the §9.2 states, tabs 2/3/2/2', async () => {
    const accounts = (await e2e.prisma.socialAccount.findMany({ where: { workspaceId: 'ws_northwind' }, orderBy: { position: 'asc' } })).filter((a) => !a.id.includes('_fx_'))
    expect(accounts.map((a) => [a.id, a.status])).toEqual([
      ['acc_tt_studio', 'connected'],
      ['acc_tt_lena', 'connecting'],
      ['acc_ig_studio', 'connected'],
      ['acc_ig_shop', 'reauth'],
      ['acc_ig_lena', 'connected'],
      ['acc_fb_studio', 'connected'],
      ['acc_fb_outlet', 'reauth'],
      ['acc_yt_studio', 'connected'],
      ['acc_yt_archive', 'disconnected'],
    ])
    const perPlatform = Object.fromEntries(['tiktok', 'instagram', 'facebook', 'youtube'].map((p) => [p, accounts.filter((a) => a.platform === p).length]))
    expect(perPlatform).toEqual({ tiktok: 2, instagram: 3, facebook: 2, youtube: 2 })
    const byId = Object.fromEntries(accounts.map((a) => [a.id, a]))
    expect(byId.acc_tt_studio!.lastSyncedAt?.toISOString()).toBe('2025-11-21T15:36:00.000Z')
    expect(byId.acc_ig_shop!.tokenExpiresAt?.toISOString()).toBe('2025-11-23T15:40:00.000Z')
    expect(byId.acc_fb_outlet!.tokenExpiresAt?.toISOString()).toBe('2025-11-18T17:00:00.000Z')
    expect(byId.acc_yt_archive).toMatchObject({ disconnectedById: 'usr_maya', accessTokenEnc: null })
    expect(byId.acc_tt_lena).toMatchObject({ externalId: null, audienceCount: null, accessTokenEnc: null })
    expect(byId.acc_fb_studio!.providerMeta).toEqual({ sandbox: { permissionRevoked: true } })
    expect(await e2e.prisma.oAuthState.count({ where: { purpose: 'account_connect', consumedAt: null } })).toBe(1)
  })

  it('sandbox tokens are encrypted and bound to their row', async () => {
    const acc = await e2e.prisma.socialAccount.findUniqueOrThrow({ where: { id: 'acc_tt_studio' } })
    expect(acc.accessTokenEnc).toMatch(/^v1:k1:/)
    expect(e2e.cipher.decrypt(acc.accessTokenEnc!, { table: 'social_accounts', rowId: 'acc_tt_studio', column: 'access_token' })).toBe('sandbox-access-acc_tt_studio')
    expect(() => e2e.cipher.decrypt(acc.accessTokenEnc!, { table: 'social_accounts', rowId: 'acc_ig_studio', column: 'access_token' })).toThrow()
  })

  it('5 account groups in position order; @northwind.kids has no members', async () => {
    const groups = await e2e.prisma.accountGroup.findMany({ where: { workspaceId: 'ws_northwind' }, orderBy: { position: 'asc' }, include: { members: true } })
    expect(groups.map((g) => [g.key, g.label, g.platforms, g.members.map((m) => m.accountId).sort()])).toEqual([
      ['northwind.studio', '@northwind.studio', ['tiktok', 'instagram'], ['acc_ig_studio', 'acc_tt_studio']],
      ['northwind.shop', '@northwind.shop', ['instagram'], ['acc_ig_shop']],
      ['northwind-yt', 'Northwind Studio (YouTube)', ['youtube'], ['acc_yt_studio']],
      ['northwind-fb', 'Northwind Studio (Facebook)', ['facebook'], ['acc_fb_studio']],
      ['northwind.kids', '@northwind.kids', ['tiktok'], []],
    ])
  })
})

describe('dev clock (sandbox)', () => {
  it('GET returns ClockInfo in the workspace zone', async () => {
    const res = await maya.get('/api/dev/clock')
    expect(ClockInfoSchema.parse(res.body)).toMatchObject({ now: '2025-11-21T15:40:00.000Z', today: '2025-11-21', mode: 'fixed', frozen: true })
  })

  it('advance moves the fixed clock everywhere (session.clock, health)', async () => {
    const res = await maya.post('/api/dev/clock', { advanceMinutes: 600 })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ now: '2025-11-22T01:40:00.000Z', today: '2025-11-21', mode: 'fixed' })
    expect((await maya.get('/api/session')).body.clock.now).toBe('2025-11-22T01:40:00.000Z')
    expect((await e2e.anon.get('/api/health')).body.clock.now).toBe('2025-11-22T01:40:00.000Z')
    const set = await maya.post('/api/dev/clock', { now: '2025-11-23T05:30:00.000Z' })
    expect(set.body).toMatchObject({ now: '2025-11-23T05:30:00.000Z', today: '2025-11-23' })
  })

  it('offset mode ticks', async () => {
    const res = await maya.post('/api/dev/clock', { now: '2025-11-21T15:40:00.000Z', mode: 'offset' })
    expect(res.body).toMatchObject({ mode: 'offset', frozen: false })
    await new Promise((r) => setTimeout(r, 30))
    expect(e2e.clock.nowMs()).toBeGreaterThan(Date.parse('2025-11-21T15:40:00.000Z'))
  })

  it('rejects empty / malformed bodies', async () => {
    expect((await maya.post('/api/dev/clock', {})).status).toBe(400)
    expect((await maya.post('/api/dev/clock', { now: 'tomorrow' })).status).toBe(400)
    expect((await maya.post('/api/dev/clock', { mode: 'system' })).status).toBe(400)
  })

  it('reseed resets data and the clock, and keeps the caller signed in', async () => {
    await e2e.prisma.workspace.update({ where: { id: 'ws_northwind' }, data: { name: 'Renamed' } })
    const res = await maya.post('/api/dev/reseed')
    expect(res.status).toBe(204)
    const cookie = String(res.headers['set-cookie']).match(/relay_session=[^;]+/)?.[0]
    expect(cookie).toBeDefined()
    maya.cookie = cookie
    const s = (await maya.get('/api/session')).body
    expect(s.workspace.name).toBe('Northwind Studio')
    expect(s.clock).toMatchObject({ now: '2025-11-21T15:40:00.000Z', mode: 'fixed' })
  })
})

describe('dev scenario (sandbox)', () => {
  it('patches the workspace scenario and validates keys', async () => {
    const res = await maya.patch('/api/dev/scenario', { uploadMbps: 10_000, youtubeInsightsOutage: false })
    expect(res.status).toBe(200)
    expect(SandboxScenarioSchema.parse(res.body)).toEqual({ youtubeInsightsOutage: false, youtubeQuotaExhaustedUntil: '2025-11-22T08:00:00Z', uploadMbps: 10_000, oauthDelayMs: 2400, reconnectDelayMs: 1500 })
    expect((await maya.patch('/api/dev/scenario', { nope: true })).status).toBe(400)
    expect((await maya.patch('/api/dev/scenario', { uploadMbps: -1 })).status).toBe(400)
  })
})
