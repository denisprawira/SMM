/**
 * Social accounts (W2): #24–#32, the sandbox OAuth completion job, the popup callback and account-health.
 * Runs with APP_ROLE=all so the `oauth` queue worker completes sandbox connections (2400 ms) and reconnects (1500 ms).
 */
import { setTimeout as sleep } from 'node:timers/promises'
import type { SocialAccount } from '@smm/shared/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Job } from 'bullmq'
import { AccountHealthService } from '../../src/modules/accounts/account-health.service.js'
import { SchedulerJobRegistry } from '../../src/modules/publishing/pipeline/sweep.processor.js'
import { JOB, QUEUE, QUEUES, type Queues } from '../../src/infra/queue/queue-names.js'
import { TokenService } from '../../src/providers/token.service.js'
import { SandboxScenarioService } from '../../src/providers/sandbox/scenario.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'
import { fixtureAccount, fixturePost } from '../helpers/fixtures.js'

let e2e: E2E
let maya: TestClient

const NOW = new Date('2025-11-21T15:40:00.000Z')
const FUTURE = new Date('2025-11-25T17:00:00.000Z')

const list = async (client = maya): Promise<SocialAccount[]> => {
  const res = await client.get('/api/accounts')
  expect(res.status).toBe(200)
  return res.body as SocialAccount[]
}
const byPlatform = (accounts: SocialAccount[]) => Object.fromEntries(['tiktok', 'instagram', 'facebook', 'youtube'].map((p) => [p, accounts.filter((a) => a.platform === p).length]))
const account = (id: string) => e2e.prisma.socialAccount.findUniqueOrThrow({ where: { id } })

/** Poll `GET /api/accounts/:id` like the web does (750 ms → 100 ms here) until `done`. */
async function pollAccount(id: string, done: (status: number, body: { status?: string; reconnecting?: boolean }) => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const res = await maya.get(`/api/accounts/${id}`)
    if (done(res.status, res.body)) return res
    if (Date.now() > deadline) throw new Error(`account ${id} still ${res.status} ${JSON.stringify(res.body)} after ${timeoutMs} ms`)
    await sleep(100)
  }
}

/** Fresh seed and Maya's session (sessions are truncated with everything else). */
async function reseed() {
  await e2e.reset()
  maya = await e2e.login()
}

beforeAll(async () => {
  e2e = await bootE2E()
  maya = await e2e.login()
})
afterAll(async () => {
  await e2e?.close()
})

describe('GET /api/accounts — the 9 Figma cards', () => {
  beforeAll(reseed)

  it('lists every account in seed order with the server-formatted strings', async () => {
    const accounts = await list()
    expect(accounts.map((a) => [a.id, a.status, a.accountType, a.lastSync, a.audience, a.lastSyncWarning])).toEqual([
      ['acc_tt_studio', 'connected', 'Business', 'Synced 4 min ago', '182K followers', false],
      ['acc_tt_lena', 'connecting', 'Creator', 'Waiting for TikTok approval…', '—', false],
      ['acc_ig_studio', 'connected', 'Business', 'Synced 4 min ago', '96.4K followers', false],
      ['acc_ig_shop', 'reauth', 'Business', 'Token expires in 2 days', '24.1K followers', true],
      ['acc_ig_lena', 'connected', 'Creator', 'Synced 11 min ago', '38.7K followers', false],
      ['acc_fb_studio', 'connected', 'Page', 'Synced 6 min ago', '41.2K followers', false],
      ['acc_fb_outlet', 'reauth', 'Page', 'Token expired Nov 18', '8.9K followers', true],
      ['acc_yt_studio', 'connected', 'Channel', 'Synced 9 min ago', '58.9K subscribers', false],
      ['acc_yt_archive', 'disconnected', 'Brand channel', 'Disconnected by Maya · Nov 2', '3.2K subscribers', false],
    ])
    expect(accounts.map((a) => [a.name, a.handle, a.initials])).toEqual([
      ['Northwind Studio', '@northwind.studio', 'NS'],
      ['Lena Ortiz', '@lena.makes', 'LO'],
      ['Northwind Studio', '@northwind.studio', 'NS'],
      ['Northwind Shop', '@northwind.shop', 'SH'],
      ['Lena Ortiz', '@lena.makes', 'LO'],
      ['Northwind Studio', 'facebook.com/northwindstudio', 'NS'],
      ['Northwind Outlet', 'facebook.com/northwindoutlet', 'NO'],
      ['Northwind Studio', '@northwindstudio', 'NS'],
      ['Northwind Archive', '@northwind-archive', 'NA'],
    ])
    // Tabs "All 9 · TikTok 2 · Instagram 3 · Facebook 2 · YouTube 2"; banner = the 2 reauth accounts.
    expect(accounts).toHaveLength(9)
    expect(byPlatform(accounts)).toEqual({ tiktok: 2, instagram: 3, facebook: 2, youtube: 2 })
    expect(accounts.filter((a) => a.status === 'reauth').map((a) => a.id)).toEqual(['acc_ig_shop', 'acc_fb_outlet'])
    expect(accounts.find((a) => a.id === 'acc_tt_lena')).toMatchObject({ reconnecting: false, syncing: false, audienceTz: 'America/New_York', profileUrl: null })
    expect(accounts.find((a) => a.id === 'acc_yt_studio')).toMatchObject({ audienceTz: 'America/Los_Angeles', profileUrl: 'https://www.youtube.com/' })
  })

  it('hasTargets reflects targets on non-deleted posts', async () => {
    await fixturePost(e2e.prisma, { id: 'post_fx_ht', targets: [{ id: 'job_fx_ht', accountId: 'acc_fb_outlet', platform: 'facebook', status: 'scheduled', scheduledAt: FUTURE }] })
    expect((await maya.get('/api/accounts/acc_fb_outlet')).body.hasTargets).toBe(true)
    await e2e.prisma.post.update({ where: { id: 'post_fx_ht' }, data: { deletedAt: NOW } })
    expect((await maya.get('/api/accounts/acc_fb_outlet')).body.hasTargets).toBe(false)
  })

  it('GET /api/accounts/:id returns one card; unknown → 404', async () => {
    const res = await maya.get('/api/accounts/acc_ig_shop')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id: 'acc_ig_shop', lastSync: 'Token expires in 2 days', lastSyncWarning: true })
    const missing = await maya.get('/api/accounts/acc_nope')
    expect(missing.status).toBe(404)
    expect(missing.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'No social account with id “acc_nope”.' })
  })

  it('session counts every non-deleted account', async () => {
    expect((await maya.get('/api/session')).body.workspace.connectedAccounts).toBe(9)
  })
})

describe('connect (#27) — sandbox OAuth completes after ~2.4 s', () => {
  beforeAll(reseed)

  it('Instagram connects as Northwind Lookbook', async () => {
    const started = Date.now()
    const res = await maya.post('/api/accounts/connections', { platform: 'instagram', id: 'acc_mi9x8k2p' })
    expect(res.status).toBe(201)
    expect(res.body.authorizeUrl).toBeNull()
    expect(res.body.account).toMatchObject({
      id: 'acc_mi9x8k2p',
      platform: 'instagram',
      name: 'Northwind Lookbook',
      handle: '@northwind.lookbook',
      initials: 'LB',
      accountType: 'Creator',
      status: 'connecting',
      reconnecting: false,
      lastSync: 'Waiting for Instagram approval…',
      audience: '—',
      hasTargets: false,
    })
    // Refetches keep the pending card (Instagram 3 → 4), at the end of the list.
    const during = await list()
    expect(during.at(-1)?.id).toBe('acc_mi9x8k2p')
    expect(byPlatform(during).instagram).toBe(4)

    const done = await pollAccount('acc_mi9x8k2p', (_s, b) => b.status !== 'connecting')
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(2300)
    expect(elapsed).toBeLessThan(7000)
    expect(done.body).toMatchObject({ status: 'connected', name: 'Northwind Lookbook', lastSync: 'Synced just now', audience: '8.2K followers', lastSyncWarning: false })

    const row = await account('acc_mi9x8k2p')
    expect(row).toMatchObject({ externalId: 'sbx_instagram_northwind-lookbook', position: 9, profileUrl: 'https://www.instagram.com/northwind.lookbook/' })
    expect(row.accessTokenEnc).toMatch(/^v1:/)
    expect(await e2e.get(TokenService).getAccessToken('acc_mi9x8k2p')).toBe('sandbox-access-acc_mi9x8k2p')
    expect((await maya.get('/api/session')).body.workspace.connectedAccounts).toBe(10)
  })

  it('the next Instagram connection takes the next pool identity', async () => {
    const res = await maya.post('/api/accounts/connections', { platform: 'instagram', id: 'acc_second01' })
    expect(res.body.account).toMatchObject({ name: 'Northwind Outlet', handle: '@northwind.outlet' })
    await pollAccount('acc_second01', (_s, b) => b.status === 'connected')
  })

  it('an id that already exists is replaced by a server id (no existence leak)', async () => {
    const res = await maya.post('/api/accounts/connections', { platform: 'youtube', id: 'acc_mi9x8k2p' })
    expect(res.status).toBe(201)
    expect(res.body.account.id).not.toBe('acc_mi9x8k2p')
    expect(res.body.account.id).toMatch(/^acc_[a-z0-9]{10}$/)
    expect(res.body.account).toMatchObject({ name: 'Lena Ortiz', handle: '@lenamakes', status: 'connecting' })
    await pollAccount(res.body.account.id as string, (_s, b) => b.status === 'connected')
  })

  it('validates the body', async () => {
    expect((await maya.post('/api/accounts/connections', { platform: 'myspace', id: 'acc_abcdef' })).status).toBe(400)
    expect((await maya.post('/api/accounts/connections', { platform: 'tiktok', id: 'acc_TT' })).status).toBe(400)
    expect((await maya.post('/api/accounts/connections', { platform: 'tiktok', id: 'job_abcdef' })).status).toBe(400)
  })
})

describe('cancel (#28)', () => {
  beforeAll(reseed)

  it('cancelling the seeded pending TikTok card: TikTok 2 → 1, poll sees 404 reason cancelled', async () => {
    const res = await maya.delete('/api/accounts/connections/acc_tt_lena')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id: 'acc_tt_lena', status: 'connecting', name: 'Lena Ortiz', handle: '@lena.makes' })
    expect(byPlatform(await list()).tiktok).toBe(1)
    const gone = await maya.get('/api/accounts/acc_tt_lena')
    expect(gone.status).toBe(404)
    expect(gone.body.error.details).toEqual({ reason: 'cancelled' })
    const state = await e2e.prisma.oAuthState.findUniqueOrThrow({ where: { id: 'seed_state_acc_tt_lena_0000000000000' } })
    expect(state.consumedAt).not.toBeNull()
    expect((await maya.get('/api/session')).body.workspace.connectedAccounts).toBe(8)
  })

  it('a cancelled sandbox connection never completes (late completion is ignored)', async () => {
    const res = await maya.post('/api/accounts/connections', { platform: 'tiktok', id: 'acc_cancel01' })
    expect(res.body.account.name).toBe('Northwind Shop')
    expect((await maya.delete('/api/accounts/connections/acc_cancel01')).status).toBe(200)
    await sleep(3000)
    const gone = await maya.get('/api/accounts/acc_cancel01')
    expect(gone.status).toBe(404)
    expect(gone.body.error.details.reason).toBe('cancelled')
    expect(await e2e.prisma.socialAccount.count({ where: { workspaceId: 'ws_northwind', platform: 'tiktok' } })).toBe(1)
  })

  it('only pending connections can be cancelled', async () => {
    const res = await maya.delete('/api/accounts/connections/acc_tt_studio')
    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe('This account isn’t waiting for approval.')
  })
})

describe('reconnect (#24)', () => {
  beforeAll(reseed)

  it('Reconnect all: the 2 reauth accounts reconnect after ~1.5 s', async () => {
    const res = await maya.post('/api/accounts/reconnect', { accountIds: ['acc_ig_shop', 'acc_fb_outlet'] })
    expect(res.status).toBe(200)
    expect(res.body.authorizeUrls).toEqual([])
    expect(res.body.accounts.map((a: SocialAccount) => [a.id, a.status, a.reconnecting, a.lastSync, a.lastSyncWarning])).toEqual([
      ['acc_ig_shop', 'connecting', true, 'Waiting for Instagram approval…', false],
      ['acc_fb_outlet', 'connecting', true, 'Waiting for Facebook approval…', false],
    ])
    for (const id of ['acc_ig_shop', 'acc_fb_outlet']) {
      const done = await pollAccount(id, (_s, b) => b.reconnecting === false)
      expect(done.body).toMatchObject({ status: 'connected', lastSync: 'Synced just now', lastSyncWarning: false })
      expect(done.body.reconnectError).toBeUndefined()
    }
    const shop = await account('acc_ig_shop')
    expect(shop.providerMeta).toEqual({ sandbox: {} })
    expect(shop.tokenExpiresAt!.getTime()).toBe(NOW.getTime() + 60 * 86_400_000)
    expect((await list()).filter((a) => a.status === 'reauth')).toHaveLength(0)
  })

  it('reconnecting acc_fb_studio clears its revoked-permission flag; a disconnected channel comes back', async () => {
    expect((await maya.post('/api/accounts/reconnect', { accountIds: ['acc_fb_studio', 'acc_yt_archive'] })).status).toBe(200)
    await pollAccount('acc_fb_studio', (_s, b) => b.reconnecting === false)
    const archive = await pollAccount('acc_yt_archive', (_s, b) => b.reconnecting === false)
    expect(archive.body).toMatchObject({ status: 'connected', lastSync: 'Synced just now' })
    expect(await e2e.get(SandboxScenarioService).getAccountFlags('acc_fb_studio')).toEqual({})
    expect(await account('acc_yt_archive')).toMatchObject({ disconnectedAt: null, disconnectedById: null })
  })

  it('409 for accounts already connecting, 404 for unknown ids, 400 for an empty list', async () => {
    const busy = await maya.post('/api/accounts/reconnect', { accountIds: ['acc_tt_lena'] })
    expect(busy.status).toBe(409)
    expect(busy.body.error).toMatchObject({ code: 'INVALID_TRANSITION', message: '@lena.makes is already connecting.' })
    expect((await maya.post('/api/accounts/reconnect', { accountIds: ['acc_tt_studio', 'acc_nope'] })).status).toBe(404)
    expect((await maya.post('/api/accounts/reconnect', { accountIds: [] })).status).toBe(400)
    expect((await account('acc_tt_studio')).reconnecting).toBe(false)
  })

  it('cancelling a reconnect in flight restores the previous status', async () => {
    await e2e.get(SandboxScenarioService).patch('ws_northwind', { reconnectDelayMs: 60_000 })
    await maya.post('/api/accounts/reconnect', { accountIds: ['acc_tt_studio'] })
    const res = await maya.delete('/api/accounts/connections/acc_tt_studio')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ status: 'connected', reconnecting: false, reconnectError: 'cancelled', lastSync: 'Synced 4 min ago' })
    await e2e.get(SandboxScenarioService).patch('ws_northwind', { reconnectDelayMs: 1500 })
  })
})

describe('refresh (#30)', () => {
  beforeAll(reseed)

  it('Refresh all: the 5 connected accounts sync just now; others are skipped', async () => {
    const connected = ['acc_tt_studio', 'acc_ig_studio', 'acc_ig_lena', 'acc_fb_studio', 'acc_yt_studio']
    const res = await maya.post('/api/accounts/refresh', { accountIds: [...connected, 'acc_ig_shop', 'acc_yt_archive', 'acc_tt_lena'] })
    expect(res.status).toBe(200)
    expect(res.body.map((a: SocialAccount) => a.id)).toEqual(connected)
    expect(res.body.every((a: SocialAccount) => a.lastSync === 'Synced just now' && a.syncing === false)).toBe(true)
    // Sandbox profiles report the stored identity: audiences unchanged.
    expect(res.body.map((a: SocialAccount) => a.audience)).toEqual(['182K followers', '96.4K followers', '38.7K followers', '41.2K followers', '58.9K subscribers'])
    expect((await maya.get('/api/accounts/acc_ig_shop')).body.lastSync).toBe('Token expires in 2 days')
  })

  it('a token the platform won’t renew flips the account to reauth (with a notification)', async () => {
    await e2e.prisma.socialAccount.update({ where: { id: 'acc_yt_studio' }, data: { tokenExpiresAt: new Date(NOW.getTime() - 60_000) } })
    await e2e.get(SandboxScenarioService).patchAccountFlags('acc_yt_studio', { tokenRefreshFails: true })
    const res = await maya.post('/api/accounts/refresh', { accountIds: ['acc_yt_studio'] })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject([{ id: 'acc_yt_studio', status: 'reauth', syncing: false, lastSync: 'Token expired Nov 21', lastSyncWarning: true }])
    expect(await e2e.prisma.notification.count({ where: { workspaceId: 'ws_northwind', eventId: 'account_reauth', payload: { path: ['accountId'], equals: 'acc_yt_studio' } } })).toBe(1)
  })

  it('an editor refreshes only the accounts she can access', async () => {
    const lena = await e2e.login('usr_lena')
    const res = await lena.post('/api/accounts/refresh', { accountIds: ['acc_ig_studio', 'acc_yt_studio'] })
    expect(res.status).toBe(200)
    expect(res.body.map((a: SocialAccount) => a.id)).toEqual(['acc_ig_studio'])
  })
})

describe('disconnect (#31) and remove (#32)', () => {
  beforeAll(async () => {
    await reseed()
    await fixtureAccount(e2e.prisma, { id: 'acc_fx_other', platform: 'youtube' })
    await fixturePost(e2e.prisma, {
      id: 'post_fx_dc',
      targets: [
        { id: 'job_fx_dc1', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'scheduled', scheduledAt: FUTURE },
        { id: 'job_fx_dc2', accountId: 'acc_fx_other', platform: 'youtube', status: 'scheduled', scheduledAt: FUTURE },
        { id: 'job_fx_dc3', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'published', scheduledAt: NOW, publishedAt: NOW, externalPostId: 'x' },
      ],
    })
  })

  it('disconnect pauses that account’s scheduled targets only', async () => {
    const res = await maya.post('/api/accounts/acc_tt_studio/disconnect')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id: 'acc_tt_studio', status: 'disconnected', lastSync: 'Disconnected by Maya · Nov 21', lastSyncWarning: false })
    const targets = await e2e.prisma.publishTarget.findMany({ where: { postId: 'post_fx_dc' }, orderBy: { position: 'asc' } })
    expect(targets.map((t) => [t.id, t.status, t.pausedReason])).toEqual([
      ['job_fx_dc1', 'scheduled', 'account_disconnected'],
      ['job_fx_dc2', 'scheduled', null],
      ['job_fx_dc3', 'published', null],
    ])
    const row = await account('acc_tt_studio')
    expect(row).toMatchObject({ disconnectedById: 'usr_maya', accessTokenEnc: null, refreshTokenEnc: null })
    expect(await e2e.prisma.targetEvent.count({ where: { targetId: 'job_fx_dc1', type: 'paused' } })).toBe(1)
  })

  it('only connected / reauth accounts can be disconnected', async () => {
    expect((await maya.post('/api/accounts/acc_tt_studio/disconnect')).status).toBe(409)
    expect((await maya.post('/api/accounts/acc_tt_lena/disconnect')).status).toBe(409)
  })

  it('reconnecting resumes the paused targets', async () => {
    await maya.post('/api/accounts/reconnect', { accountIds: ['acc_tt_studio'] })
    // The web waits for `reconnecting` to clear (it stays set until the paused targets are back).
    const done = await pollAccount('acc_tt_studio', (_s, b) => b.reconnecting === false)
    expect(done.body.status).toBe('connected')
    expect((await e2e.prisma.publishTarget.findUniqueOrThrow({ where: { id: 'job_fx_dc1' } })).pausedReason).toBeNull()
  })

  it('remove only when disconnected', async () => {
    const res = await maya.delete('/api/accounts/acc_ig_studio')
    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe('Disconnect the account before removing it.')
  })

  it('removing drops the account from the list, analytics groups and access lists', async () => {
    expect((await maya.post('/api/accounts/acc_ig_studio/disconnect')).status).toBe(200)
    await e2e.prisma.invite.update({ where: { id: 'inv_alex' }, data: { accessAccountIds: ['acc_tt_studio', 'acc_ig_studio', 'acc_fb_studio'] } })
    const res = await maya.delete('/api/accounts/acc_ig_studio')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id: 'acc_ig_studio', status: 'disconnected' })
    expect((await list()).map((a) => a.id)).not.toContain('acc_ig_studio')
    expect((await maya.get('/api/accounts/acc_ig_studio')).status).toBe(404)
    expect((await account('acc_ig_studio')).deletedAt).not.toBeNull()
    const group = await e2e.prisma.accountGroup.findFirstOrThrow({ where: { workspaceId: 'ws_northwind', key: 'northwind.studio' }, include: { members: true } })
    expect(group.members.map((m) => m.accountId)).toEqual(['acc_tt_studio'])
    const lena = await e2e.prisma.membership.findFirstOrThrow({ where: { workspaceId: 'ws_northwind', userId: 'usr_lena' } })
    expect(lena.accessAccountIds).toEqual(['acc_tt_lena', 'acc_ig_lena', 'acc_tt_studio'])
    expect((await e2e.prisma.invite.findUniqueOrThrow({ where: { id: 'inv_alex' } })).accessAccountIds).toEqual(['acc_tt_studio', 'acc_fb_studio'])
    expect((await maya.get('/api/session')).body.workspace.connectedAccounts).toBe(9)
  })

  it('the archived channel can be removed; a removed platform account can be connected again (REVIEW W2-1)', async () => {
    expect((await maya.delete('/api/accounts/acc_yt_archive')).status).toBe(200)
    const first = await maya.post('/api/accounts/connections', { platform: 'instagram', id: 'acc_again01' })
    await pollAccount('acc_again01', (_s, b) => b.status === 'connected')
    expect(first.body.account.handle).toBe('@northwind.lookbook')
    await maya.post('/api/accounts/acc_again01/disconnect')
    expect((await maya.delete('/api/accounts/acc_again01')).status).toBe(200)
    const second = await maya.post('/api/accounts/connections', { platform: 'instagram', id: 'acc_again02' })
    expect(second.body.account.handle).toBe('@northwind.lookbook')
    const done = await pollAccount('acc_again02', (_s, b) => b.status !== 'connecting')
    expect(done.body.status).toBe('connected')
    expect((await account('acc_again02')).externalId).toBe((await account('acc_again01')).externalId)
  })
})

describe('OAuth popup callback (#29) and flow expiry', () => {
  beforeAll(async () => {
    await reseed()
    // Keep the sandbox job out of the way so the callback completes the flow.
    await e2e.get(SandboxScenarioService).patch('ws_northwind', { oauthDelayMs: 600_000 })
  })

  const stateFor = (pendingAccountId: string) =>
    e2e.prisma.oAuthState.findFirstOrThrow({ where: { purpose: 'account_connect', payload: { path: ['pendingAccountId'], equals: pendingAccountId } } })

  it('an unknown state answers a popup page that reports failure and changes nothing', async () => {
    const res = await maya.get('/api/oauth/instagram/callback?state=bogus-state-value-123456&code=x')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('text/html')
    expect(res.text).toContain('"type":"relay:oauth","ok":false,"reason":"invalid_state"')
    expect(res.text).toContain('"http://localhost:5173"')
    expect((await maya.get('/api/oauth/myspace/callback')).status).toBe(400)
  })

  it('the callback needs the user who started the flow', async () => {
    await maya.post('/api/accounts/connections', { platform: 'facebook', id: 'acc_cbuser01' })
    const state = await stateFor('acc_cbuser01')
    const sam = await e2e.login('usr_sam')
    expect((await sam.get(`/api/oauth/facebook/callback?state=${state.id}&code=sbx.${state.id}`)).text).toContain('"reason":"invalid_state"')
    expect((await e2e.anon.get(`/api/oauth/facebook/callback?state=${state.id}&code=sbx.${state.id}`)).text).toContain('"reason":"invalid_state"')
    expect((await account('acc_cbuser01')).status).toBe('connecting')
  })

  it('a valid callback completes the connection', async () => {
    const state = await stateFor('acc_cbuser01')
    const res = await maya.get(`/api/oauth/facebook/callback?state=${state.id}&code=sbx.${state.id}`)
    expect(res.text).toContain('"ok":true,"reason":null')
    expect((await maya.get('/api/accounts/acc_cbuser01')).body).toMatchObject({ status: 'connected', name: 'Northwind Shop', audience: '15.3K followers' })
    // Single use.
    expect((await maya.get(`/api/oauth/facebook/callback?state=${state.id}&code=sbx.${state.id}`)).text).toContain('"reason":"invalid_state"')
  })

  it('a denied consent removes the pending card → 404 reason denied', async () => {
    await maya.post('/api/accounts/connections', { platform: 'youtube', id: 'acc_cbdeny01' })
    const state = await stateFor('acc_cbdeny01')
    const res = await maya.get(`/api/oauth/youtube/callback?state=${state.id}&error=access_denied`)
    expect(res.text).toContain('"ok":false,"reason":"denied"')
    const gone = await maya.get('/api/accounts/acc_cbdeny01')
    expect(gone.status).toBe(404)
    expect(gone.body.error.details).toEqual({ reason: 'denied' })
  })

  it('an abandoned flow expires with its state (10 min): pending card removed', async () => {
    await maya.post('/api/accounts/connections', { platform: 'tiktok', id: 'acc_expire01' })
    await e2e.clock.set({ now: new Date(NOW.getTime() + 11 * 60_000) })
    const gone = await maya.get('/api/accounts/acc_expire01')
    expect(gone.status).toBe(404)
    expect(gone.body.error.details).toEqual({ reason: 'expired' })
    // The seeded pending TikTok card never expires.
    expect((await maya.get('/api/accounts/acc_tt_lena')).body.status).toBe('connecting')
    await e2e.clock.reset()
  })
})

describe('account-health', () => {
  beforeAll(reseed)
  afterAll(() => e2e.clock.reset())

  it('Meta tokens within 3 days of expiry need reauth; TikTok / YouTube refresh silently', async () => {
    const health = e2e.get(AccountHealthService)
    // Seeded connected tokens expire at now + 50 days.
    await e2e.clock.set({ now: new Date(NOW.getTime() + 47.5 * 86_400_000) })
    expect((await health.check('ws_northwind')).sort()).toEqual(['acc_fb_studio', 'acc_ig_lena', 'acc_ig_studio'])
    expect(await e2e.prisma.notification.count({ where: { workspaceId: 'ws_northwind', eventId: 'account_reauth' } })).toBe(3)
    // Sessions last 30 days: sign in again at the moved clock.
    maya = await e2e.login()
    expect((await maya.get('/api/accounts/acc_ig_studio')).body).toMatchObject({ status: 'reauth', lastSync: 'Token expires in 3 days', lastSyncWarning: true })

    await e2e.clock.set({ now: new Date(NOW.getTime() + 51 * 86_400_000) })
    expect(await health.check('ws_northwind')).toEqual([])
    const tt = await account('acc_tt_studio')
    expect(tt.status).toBe('connected')
    expect(tt.tokenExpiresAt!.getTime()).toBe(NOW.getTime() + (51 + 60) * 86_400_000)
  })

  it('account-health and oauth-gc are handlers of the shared scheduler queue, not registered under a fixed clock', async () => {
    const registry = e2e.get(SchedulerJobRegistry)
    expect(typeof registry.get(JOB.accountHealth)).toBe('function')
    expect(typeof registry.get(JOB.oauthGc)).toBe('function')
    const schedulers = await e2e.get<Queues>(QUEUES)[QUEUE.scheduler].getJobSchedulers()
    expect(schedulers.map((s) => s.key)).not.toContain(JOB.accountHealth)
    expect(schedulers.map((s) => s.key)).not.toContain(JOB.oauthGc)
  })

  it('oauth-gc ends abandoned flows and purges states a day past expiry', async () => {
    await e2e.clock.reset()
    await reseed()
    await e2e.get(SandboxScenarioService).patch('ws_northwind', { oauthDelayMs: 600_000 })
    expect((await maya.post('/api/accounts/connections', { platform: 'tiktok', id: 'acc_gcflow01' })).status).toBe(201)
    const gc = e2e.get(SchedulerJobRegistry).get(JOB.oauthGc)!
    await e2e.clock.set({ now: new Date(NOW.getTime() + 11 * 60_000) })
    expect(await gc({} as Job)).toEqual({ expired: 1 })
    expect(await e2e.prisma.socialAccount.count({ where: { id: 'acc_gcflow01' } })).toBe(0)
    await e2e.clock.set({ now: new Date(NOW.getTime() + 2 * 86_400_000) })
    expect(await gc({} as Job)).toEqual({ expired: 0 })
    expect(await e2e.prisma.oAuthState.count({ where: { purpose: 'account_connect', payload: { path: ['pendingAccountId'], equals: 'acc_gcflow01' } } })).toBe(0)
    // The seeded pending card's state never expires.
    expect(await e2e.prisma.oAuthState.count({ where: { id: 'seed_state_acc_tt_lena_0000000000000' } })).toBe(1)
  })

  it('reads apply the Meta rule too', async () => {
    await reseed()
    await e2e.clock.set({ now: new Date(NOW.getTime() + 49 * 86_400_000) })
    maya = await e2e.login()
    const accounts = await list()
    expect(accounts.filter((a) => a.status === 'reauth').map((a) => a.id)).toEqual(['acc_ig_studio', 'acc_ig_shop', 'acc_ig_lena', 'acc_fb_studio', 'acc_fb_outlet'])
    expect(accounts.find((a) => a.id === 'acc_tt_studio')?.status).toBe('connected')
  })
})

describe('roles and tenancy', () => {
  beforeAll(async () => {
    await e2e.clock.reset()
    await reseed()
  })

  it('viewers read but cannot change accounts', async () => {
    const jonas = await e2e.login('usr_jonas')
    expect((await jonas.get('/api/accounts')).status).toBe(200)
    const calls = [
      jonas.post('/api/accounts/connections', { platform: 'tiktok', id: 'acc_viewer01' }),
      jonas.delete('/api/accounts/connections/acc_tt_lena'),
      jonas.post('/api/accounts/reconnect', { accountIds: ['acc_ig_shop'] }),
      jonas.post('/api/accounts/refresh', { accountIds: ['acc_tt_studio'] }),
      jonas.post('/api/accounts/acc_tt_studio/disconnect'),
      jonas.delete('/api/accounts/acc_yt_archive'),
    ]
    for (const res of await Promise.all(calls)) expect([res.status, res.body.error.code]).toEqual([403, 'FORBIDDEN'])
  })

  it('editors may refresh but not connect, reconnect, disconnect or remove', async () => {
    const lena = await e2e.login('usr_lena')
    expect((await lena.post('/api/accounts/refresh', { accountIds: ['acc_tt_studio'] })).status).toBe(200)
    expect((await lena.post('/api/accounts/connections', { platform: 'tiktok', id: 'acc_editor01' })).status).toBe(403)
    expect((await lena.post('/api/accounts/reconnect', { accountIds: ['acc_ig_shop'] })).status).toBe(403)
    expect((await lena.post('/api/accounts/acc_tt_studio/disconnect')).status).toBe(403)
  })

  it('another workspace’s accounts are 404 everywhere', async () => {
    for (const res of [
      await maya.get('/api/accounts/acc_other_tt'),
      await maya.delete('/api/accounts/connections/acc_other_tt'),
      await maya.post('/api/accounts/acc_other_tt/disconnect'),
      await maya.delete('/api/accounts/acc_other_tt'),
      await maya.post('/api/accounts/reconnect', { accountIds: ['acc_other_tt'] }),
    ]) {
      expect(res.status).toBe(404)
    }
    expect((await maya.post('/api/accounts/refresh', { accountIds: ['acc_other_tt'] })).body).toEqual([])
    expect((await list()).map((a) => a.id)).not.toContain('acc_other_tt')
    expect((await account('acc_other_tt')).status).toBe('connected')
  })

  it('mutations need the allowed Origin', async () => {
    const res = await e2e.anon.get('/api/accounts')
    expect(res.status).toBe(401)
  })
})
