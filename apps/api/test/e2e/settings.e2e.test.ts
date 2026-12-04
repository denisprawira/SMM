import { SessionSchema } from '@smm/shared'
import { IntegrationsDataSchema, NotificationSettingsSchema, ProfileSchema, TeamListSchema, WorkspaceSettingsSchema } from '@smm/shared/settings'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sha256Hex } from '../../src/auth/oauth-state.service.js'
import { SandboxMailer } from '../../src/modules/settings/mailer.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import { sessionCookieFrom, TestClient } from '../helpers/auth.js'

/*
 * W1 · Settings & team (DESIGN §5.2 #50–#62, #55b, #55c; §9.7 / §9.8 #9). Every seed figure is asserted as the exact
 * object the web renders (the mock's literals), including key order where the web dirty-checks with JSON.stringify.
 */

let e2e: E2E
let maya: TestClient
let mailer: SandboxMailer

const WS = 'ws_northwind'

/** Seed figures (the web mock's literals; DESIGN §9.7). */
const SEED_WORKSPACE = { name: 'Northwind Studio', slug: 'northwind', logo: null, timeZone: 'America/New_York', weekStart: 'monday' }
const SEED_TEAM = [
  { id: 'usr_maya', name: 'Maya Rahman', email: 'maya@northwind.studio', initials: 'MR', role: 'owner', access: 'all', lastActive: 'Now', you: true },
  { id: 'usr_lena', name: 'Lena Ortiz', email: 'lena@northwind.studio', initials: 'LO', role: 'editor', access: 4, lastActive: '2h ago' },
  { id: 'usr_sam', name: 'Sam Chen', email: 'sam@northwind.studio', initials: 'SC', role: 'admin', access: 'all', lastActive: 'Yesterday' },
  { id: 'usr_priya', name: 'Priya Nair', email: 'priya@freelance.co', initials: 'PN', role: 'contributor', access: 2, lastActive: 'Nov 17' },
  { id: 'usr_jonas', name: 'Jonas Weber', email: 'jonas@northwind.studio', initials: 'JW', role: 'viewer', access: 'all', lastActive: 'Nov 12' },
  { id: 'inv_alex', name: null, email: 'alex@agency.io', initials: 'AL', role: 'editor', access: 3, lastActive: 'Pending', invite: { by: 'Maya', on: 'Nov 20' } },
]
const SEED_PROFILE = { fullName: 'Maya Rahman', email: 'maya@northwind.studio', photo: null, timeZone: 'workspace', dateFormat: 'mdy-12' }
const SEED_NOTIFICATIONS = {
  events: [
    { id: 'publish_failed', group: 'publishing', title: 'A target fails to publish', description: 'Includes the error and a retry link', channels: { inApp: true, email: true, slack: true } },
    { id: 'post_published', group: 'publishing', title: 'A post is published', description: 'One summary per post, not per target', channels: { inApp: true, email: false, slack: false } },
    { id: 'post_upcoming', group: 'publishing', title: 'A scheduled post is about to go out', description: '15 minutes before', channels: { inApp: false, email: false, slack: false } },
    { id: 'account_reauth', group: 'accounts', title: 'An account needs reauthorization', description: 'Sent 3 days before tokens expire', channels: { inApp: true, email: true, slack: true } },
    { id: 'drive_issue', group: 'accounts', title: 'Google Drive is disconnected or a file goes missing', description: 'Scheduled posts using it are paused', channels: { inApp: true, email: true, slack: false } },
    { id: 'weekly_summary', group: 'reports', title: 'Weekly performance summary', description: 'Mondays at 9:00 AM', channels: { inApp: false, email: true, slack: false } },
    { id: 'team_activity', group: 'reports', title: 'Team activity', description: 'Invites, role changes, new connections', channels: { inApp: true, email: false, slack: false } },
  ],
  slack: { channel: '#social-ops', workspace: 'Northwind HQ' },
}
const SEED_SLACK_CHANNELS = [
  { value: '#social-ops', description: 'Social team · 8 members' },
  { value: '#marketing', description: 'Marketing · 23 members' },
  { value: '#content-team', description: 'Content · 6 members' },
  { value: '#alerts', description: 'Ops alerts · 12 members' },
]
const SEED_INTEGRATIONS = {
  drive: { folder: 'My Drive / Northwind / Content 2025', access: 'read-only access' },
  platforms: [
    { platform: 'tiktok', api: 'Content Posting API', summary: '2 accounts · 1 connecting', permissions: 'Upload videos, read basic profile & video stats', reauth: 0, health: 'operational', healthLabel: 'Operational' },
    { platform: 'instagram', api: 'Instagram Graph API (via Facebook Login)', summary: '3 accounts · 1 needs reauth', permissions: 'Publish Reels & posts, read insights', reauth: 1, health: 'operational', healthLabel: 'Operational' },
    { platform: 'facebook', api: 'Pages API', summary: '2 Pages · 1 needs reauth', permissions: 'Publish to Pages, read Page insights', reauth: 1, health: 'operational', healthLabel: 'Operational' },
    { platform: 'youtube', api: 'YouTube Data API v3', summary: '2 channels · 1 disconnected', permissions: 'Upload videos, manage thumbnails, read analytics', reauth: 0, health: 'degraded', healthLabel: 'Degraded — uploads slower than usual' },
  ],
  // DESIGN §9.8 #9: stagger is seeded ON (the mock showed OFF).
  defaults: { autoRetry: true, stagger: true, requireApproval: true },
}
const LOGO = { id: 'drv_logo_night', name: 'northwind-mark-dark.png', tone: 'night' }
const PHOTO = { id: 'drv_portrait_studio', name: 'maya-portrait.jpg', tone: 'studio' }

/**
 * The Drive index rows these tests need (content folder path, brand images, one video). The drive package's seed
 * provides them; until that seed exists in this checkout, insert the same rows as fixtures.
 */
async function ensureDrive() {
  const existing = await e2e.prisma.driveConnection.findUnique({ where: { workspaceId: WS } })
  if (existing) return existing.id
  const conn = await e2e.prisma.driveConnection.create({
    data: {
      id: 'dc_fx_settings',
      workspaceId: WS,
      connected: true,
      googleEmail: 'maya@northwind.studio',
      connectedSince: new Date('2025-09-12T16:00:00Z'),
      lastSyncedAt: new Date('2025-11-21T15:38:00Z'),
      contentFolderId: 'content-2025',
      brandFolderId: 'brand-assets',
    },
  })
  const folders = [
    ['root', 'My Drive', null],
    ['northwind', 'Northwind', 'root'],
    ['content-2025', 'Content 2025', 'northwind'],
    ['brand-assets', 'Brand assets', 'northwind'],
  ] as const
  await e2e.prisma.driveFolder.createMany({
    data: folders.map(([driveId, name, parentDriveId], position) => ({ connectionId: conn.id, driveId, name, parentDriveId, items: 0, videos: 0, images: 0, subfolders: 0, position })),
  })
  const images = [
    ['drv_logo_night', 'northwind-mark-dark.png', 'night'],
    ['drv_logo_sand', 'northwind-mark-sand.png', 'sand'],
    ['drv_logo_ocean', 'northwind-wave.png', 'ocean'],
    ['drv_portrait_studio', 'maya-portrait.jpg', 'studio'],
    ['drv_team_forest', 'team-offsite.jpg', 'forest'],
    ['drv_lookbook_berry', 'lookbook-cover.jpg', 'berry'],
  ] as const
  await e2e.prisma.driveFile.createMany({
    data: images.map(([driveId, name, tone], i) => ({
      connectionId: conn.id,
      driveId,
      name,
      mimeType: name.endsWith('.png') ? 'image/png' : 'image/jpeg',
      kind: 'image' as const,
      tone,
      parentDriveId: 'brand-assets',
      sizeBytes: 1_000_000n,
      modifiedAt: new Date('2025-09-15T00:00:00Z'),
      modifiedByName: 'Maya Rahman',
      width: 2400,
      height: 2400,
      format: name.endsWith('.png') ? 'PNG' : 'JPG',
      indexOrder: 100 + i,
    })),
  })
  return conn.id
}

/** Any indexed video (seeded by the drive package, or a fixture). */
async function anyVideoId(connectionId: string) {
  const video = await e2e.prisma.driveFile.findFirst({ where: { connectionId, kind: 'video' } })
  if (video) return video.driveId
  const fx = await e2e.prisma.driveFile.create({
    data: {
      connectionId,
      driveId: 'f_fx_settings_video',
      name: 'fixture.mp4',
      mimeType: 'video/mp4',
      kind: 'video',
      tone: 'ocean',
      parentDriveId: 'content-2025',
      durationSec: 42,
      sizeBytes: 248_000_000n,
      modifiedAt: new Date('2025-11-01T00:00:00Z'),
      modifiedByName: 'Maya Rahman',
      width: 1080,
      height: 1920,
      format: 'MP4',
      indexOrder: 999,
    },
  })
  return fx.driveId
}

/** Fresh seed (+ Drive index rows) and Maya's session (sessions are truncated with everything else). */
async function reseed() {
  await e2e.reset()
  await ensureDrive()
  mailer.clear()
  maya = await e2e.login()
}

const outboxFor = (email: string) => mailer.outbox().filter((m) => m.to === email)
const tokenOf = (url: string) => url.split('/join/')[1]!

beforeAll(async () => {
  e2e = await bootE2E()
  mailer = e2e.get(SandboxMailer)
  maya = await e2e.login()
  await ensureDrive()
})
afterAll(async () => {
  await e2e?.close()
})

/* ── Seed figures ─────────────────────────────────────────────────── */

describe('seed figures (GET)', () => {
  it('#50 workspace — exact object and key order', async () => {
    const res = await maya.get('/api/settings/workspace')
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).toBe(JSON.stringify(SEED_WORKSPACE))
    WorkspaceSettingsSchema.parse(res.body)
  })

  it('#51 team — 5 members owner first, then the pending invite (access 4/2/3, last active labels)', async () => {
    const res = await maya.get('/api/settings/team')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(SEED_TEAM)
    // Key order as the mock rows (not dirty-checked, but kept stable).
    expect(JSON.stringify(res.body)).toBe(JSON.stringify(SEED_TEAM))
    TeamListSchema.parse(res.body)
  })

  it('#56 profile — exact object and key order', async () => {
    const res = await maya.get('/api/me/profile')
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).toBe(JSON.stringify(SEED_PROFILE))
    ProfileSchema.parse(res.body)
  })

  it('#57 notifications — 7 catalog events with Maya’s preferences and the Slack destination', async () => {
    const res = await maya.get('/api/me/notifications')
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).toBe(JSON.stringify(SEED_NOTIFICATIONS))
    NotificationSettingsSchema.parse(res.body)
  })

  it('#60 Slack channels — the 4 sandbox channels', async () => {
    const res = await maya.get('/api/settings/notifications/slack/channels')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(SEED_SLACK_CHANNELS)
  })

  it('#61 integrations — Drive folder, 4 platform rows, defaults with Stagger ON', async () => {
    const res = await maya.get('/api/settings/integrations')
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).toBe(JSON.stringify(SEED_INTEGRATIONS))
    IntegrationsDataSchema.parse(res.body)
  })

  it('a member of another workspace sees only their own team', async () => {
    const olivia = await e2e.login('usr_other')
    const res = await olivia.get('/api/settings/team')
    expect(res.body).toEqual([{ id: 'usr_other', name: 'Olivia Other', email: 'olivia@other.co', initials: 'OO', role: 'owner', access: 'all', lastActive: 'Now', you: true }])
    expect((await olivia.get('/api/settings/workspace')).body.name).toBe('Other Co')
  })
})

/* ── Workspace & profile writes ───────────────────────────────────── */

describe('#50 PUT workspace', () => {
  beforeAll(reseed)

  it('round trip: the PUT response and the next GET equal the submitted values byte for byte (dirty check stays clean)', async () => {
    const saved = (await maya.get('/api/settings/workspace')).body
    const values = { ...saved, name: '  Northwind Studio HQ ', slug: 'northwind-hq', logo: LOGO, timeZone: 'Europe/Berlin', weekStart: 'sunday' }
    const put = await maya.put('/api/settings/workspace', values)
    expect(put.status).toBe(200)
    const expected = { ...values, name: 'Northwind Studio HQ' }
    expect(JSON.stringify(put.body)).toBe(JSON.stringify(expected))
    const get = await maya.get('/api/settings/workspace')
    expect(JSON.stringify(get.body)).toBe(JSON.stringify(expected))
    // A second save of the same values is a no-op round trip as well.
    const again = await maya.put('/api/settings/workspace', get.body)
    expect(JSON.stringify(again.body)).toBe(JSON.stringify(expected))
    const session = SessionSchema.parse((await maya.get('/api/session')).body)
    expect(session.workspace).toMatchObject({ name: 'Northwind Studio HQ', initial: 'N', timeZone: 'Europe/Berlin', weekStart: 'sunday' })
  })

  it('stores the Drive index’s name and tone for the logo, whatever the client sent', async () => {
    const saved = (await maya.get('/api/settings/workspace')).body
    const put = await maya.put('/api/settings/workspace', { ...saved, logo: { id: 'drv_logo_ocean', name: 'renamed.png', tone: 'sunset' } })
    expect(put.status).toBe(200)
    expect(put.body.logo).toEqual({ id: 'drv_logo_ocean', name: 'northwind-wave.png', tone: 'ocean' })
    expect((await maya.put('/api/settings/workspace', { ...saved, logo: null })).body.logo).toBeNull()
  })

  it('client validation rules → 400 with the card’s messages', async () => {
    const base = SEED_WORKSPACE
    const cases: [object, string][] = [
      [{ ...base, name: '   ' }, 'name: Workspace name is required.'],
      [{ ...base, name: 'x'.repeat(49) }, 'name: Keep the name under 48 characters.'],
      [{ ...base, slug: '' }, 'slug: Workspace URL is required.'],
      [{ ...base, slug: 'North Wind' }, 'slug: Use only lowercase letters, numbers and dashes.'],
      [{ ...base, slug: 'nw' }, 'slug: Use at least 3 characters.'],
      [{ ...base, slug: '-northwind' }, 'slug: The URL can’t start or end with a dash.'],
    ]
    for (const [body, message] of cases) {
      const res = await maya.put('/api/settings/workspace', body)
      expect(res.status, message).toBe(400)
      expect(res.body.error).toMatchObject({ code: 'VALIDATION_FAILED', message })
    }
    expect((await maya.put('/api/settings/workspace', { ...base, timeZone: 'Mars/Olympus' })).status).toBe(400)
    expect((await maya.put('/api/settings/workspace', { ...base, weekStart: 'friday' })).status).toBe(400)
    expect((await maya.put('/api/settings/workspace', { ...base, logo: { id: 'drv_logo_night', name: 'x', tone: 'neon' } })).status).toBe(400)
  })

  it('slug taken by another workspace → 409 SLUG_TAKEN', async () => {
    const res = await maya.put('/api/settings/workspace', { ...SEED_WORKSPACE, slug: 'other-co' })
    expect(res.status).toBe(409)
    expect(res.body.error).toMatchObject({ code: 'SLUG_TAKEN', message: 'relay.app/other-co is already taken. Try another URL.' })
  })

  it('logo must be an indexed image of the connected Drive → 422', async () => {
    const conn = await e2e.prisma.driveConnection.findUniqueOrThrow({ where: { workspaceId: WS } })
    const video = await anyVideoId(conn.id)
    const video422 = await maya.put('/api/settings/workspace', { ...SEED_WORKSPACE, logo: { id: video, name: 'v.mp4', tone: 'ocean' } })
    expect(video422.status).toBe(422)
    expect(video422.body.error).toMatchObject({ code: 'UNPROCESSABLE', message: 'Pick an image from your connected Drive.' })
    expect((await maya.put('/api/settings/workspace', { ...SEED_WORKSPACE, logo: { id: 'drv_missing', name: 'x.png', tone: 'night' } })).status).toBe(422)

    // Keep the stored logo while Drive is disconnected; a new pick needs Drive.
    expect((await maya.put('/api/settings/workspace', { ...SEED_WORKSPACE, logo: LOGO })).status).toBe(200)
    await e2e.prisma.driveConnection.update({ where: { id: conn.id }, data: { connected: false } })
    try {
      expect((await maya.put('/api/settings/workspace', { ...SEED_WORKSPACE, name: 'Northwind', logo: LOGO })).status).toBe(200)
      const swap = await maya.put('/api/settings/workspace', { ...SEED_WORKSPACE, logo: { id: 'drv_logo_sand', name: 'northwind-mark-sand.png', tone: 'sand' } })
      expect(swap.status).toBe(422)
      expect(swap.body.error.message).toBe('Connect Google Drive to choose an image.')
    } finally {
      await e2e.prisma.driveConnection.update({ where: { id: conn.id }, data: { connected: true } })
    }
  })
})

describe('#56 PUT profile', () => {
  beforeAll(reseed)

  it('round trip keeps key order; email is ignored; session name/initials follow', async () => {
    const saved = (await maya.get('/api/me/profile')).body
    const values = { ...saved, fullName: ' Maya R. Rahman ', email: 'hacker@evil.test', photo: PHOTO, timeZone: 'Asia/Jakarta', dateFormat: 'iso-24' }
    const put = await maya.put('/api/me/profile', values)
    expect(put.status).toBe(200)
    const expected = { fullName: 'Maya R. Rahman', email: 'maya@northwind.studio', photo: PHOTO, timeZone: 'Asia/Jakarta', dateFormat: 'iso-24' }
    expect(JSON.stringify(put.body)).toBe(JSON.stringify(expected))
    expect(JSON.stringify((await maya.get('/api/me/profile')).body)).toBe(JSON.stringify(expected))
    const session = SessionSchema.parse((await maya.get('/api/session')).body)
    expect(session.user).toMatchObject({ name: 'Maya R. Rahman', firstName: 'Maya', initials: 'MR', email: 'maya@northwind.studio' })
    // 'workspace' follows the workspace zone again.
    expect((await maya.put('/api/me/profile', { ...expected, timeZone: 'workspace' })).body.timeZone).toBe('workspace')
  })

  it('validation and photo rule (REVIEW W1-2)', async () => {
    const res = await maya.put('/api/me/profile', { ...SEED_PROFILE, fullName: '  ' })
    expect(res.status).toBe(400)
    expect(res.body.error.message).toBe('fullName: Full name is required.')
    expect((await maya.put('/api/me/profile', { ...SEED_PROFILE, fullName: 'x'.repeat(61) })).body.error.message).toBe('fullName: Keep your name under 60 characters.')
    expect((await maya.put('/api/me/profile', { ...SEED_PROFILE, dateFormat: 'dd/mm' })).status).toBe(400)
    expect((await maya.put('/api/me/profile', { ...SEED_PROFILE, timeZone: 'Mars/Olympus' })).status).toBe(400)
    const photo = await maya.put('/api/me/profile', { ...SEED_PROFILE, photo: { id: 'drv_nope', name: 'x.jpg', tone: 'studio' } })
    expect(photo.status).toBe(422)
    expect(photo.body.error.code).toBe('UNPROCESSABLE')
  })

  it('a viewer edits their own profile only', async () => {
    const jonas = await e2e.login('usr_jonas')
    const res = await jonas.put('/api/me/profile', { fullName: 'Jonas W. Weber', email: 'jonas@northwind.studio', photo: null, timeZone: 'Europe/Berlin', dateFormat: 'dmy-24' })
    expect(res.status).toBe(200)
    expect(res.body.fullName).toBe('Jonas W. Weber')
    // Maya's profile (renamed above) is untouched.
    expect((await maya.get('/api/me/profile')).body.fullName).toBe('Maya R. Rahman')
  })
})

/* ── Team ─────────────────────────────────────────────────────────── */

describe('#52 invite', () => {
  beforeAll(reseed)

  it('201 → pending row (normalised email, AL-style initials, all accounts, Invited by Maya · Today) and an email', async () => {
    const res = await maya.post('/api/settings/team/invites', { email: '  New.Person@Example.com ', role: 'contributor' })
    expect(res.status).toBe(201)
    expect(res.body).toEqual({
      id: expect.stringMatching(/^inv_[a-z0-9]{10}$/),
      name: null,
      email: 'new.person@example.com',
      initials: 'NE',
      role: 'contributor',
      access: 'all',
      lastActive: 'Pending',
      invite: { by: 'Maya', on: 'Today' },
    })
    const team = (await maya.get('/api/settings/team')).body as { id: string }[]
    expect(team.map((m) => m.id)).toEqual([...SEED_TEAM.map((m) => m.id), res.body.id])
    const mails = outboxFor('new.person@example.com')
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({ kind: 'invite', subject: 'Maya Rahman invited you to Northwind Studio on Relay', meta: { inviteId: res.body.id } })
    expect(mails[0]!.meta.url).toMatch(/^http:\/\/localhost:5173\/join\/[A-Za-z0-9_-]{43}$/)
    const row = await e2e.prisma.invite.findUniqueOrThrow({ where: { id: res.body.id } })
    expect(row.tokenHash).toBe(sha256Hex(tokenOf(mails[0]!.meta.url!)))
    expect(row.invitedById).toBe('usr_maya')
  })

  it('duplicates → 409 ALREADY_MEMBER / INVITE_PENDING (case-insensitive)', async () => {
    const member = await maya.post('/api/settings/team/invites', { email: 'LENA@northwind.studio', role: 'viewer' })
    expect(member.status).toBe(409)
    expect(member.body.error).toMatchObject({ code: 'ALREADY_MEMBER', message: 'Lena Ortiz is already on the team.' })
    const pending = await maya.post('/api/settings/team/invites', { email: 'Alex@Agency.io', role: 'viewer' })
    expect(pending.status).toBe(409)
    expect(pending.body.error).toMatchObject({ code: 'INVITE_PENDING', message: 'alex@agency.io already has a pending invite.' })
  })

  it('a removed member can be invited again', async () => {
    const res = await maya.post('/api/settings/team/invites', { email: 'daniel@northwind.studio', role: 'editor' })
    expect(res.status).toBe(201)
  })

  it('validation → 400', async () => {
    const bad = await maya.post('/api/settings/team/invites', { email: 'not-an-email', role: 'editor' })
    expect(bad.status).toBe(400)
    expect(bad.body.error.message).toBe('email: Enter a valid email, like name@company.com.')
    expect((await maya.post('/api/settings/team/invites', { email: ' ', role: 'editor' })).body.error.message).toBe('email: Enter an email address.')
    expect((await maya.post('/api/settings/team/invites', { email: 'x@y.co', role: 'owner' })).status).toBe(400)
    expect((await maya.post('/api/settings/team/invites', { email: 'x@y.co' })).status).toBe(400)
  })
})

describe('#53 change role', () => {
  beforeAll(reseed)

  it('member (by user id) and invite (by invite id)', async () => {
    const lena = await maya.patch('/api/settings/team/usr_lena', { role: 'contributor' })
    expect(lena.status).toBe(200)
    expect(lena.body).toEqual({ ...SEED_TEAM[1], role: 'contributor' })
    const alex = await maya.patch('/api/settings/team/inv_alex', { role: 'viewer' })
    expect(alex.status).toBe(200)
    expect(alex.body).toEqual({ ...SEED_TEAM[5], role: 'viewer' })
    const team = (await maya.get('/api/settings/team')).body as { id: string; role: string }[]
    expect(team.find((m) => m.id === 'usr_lena')?.role).toBe('contributor')
    expect(team.find((m) => m.id === 'inv_alex')?.role).toBe('viewer')
  })

  it('admins publish everywhere: promoting a restricted member shows All accounts; demoting restores the list', async () => {
    expect((await maya.patch('/api/settings/team/usr_lena', { role: 'admin' })).body.access).toBe('all')
    expect((await maya.patch('/api/settings/team/usr_lena', { role: 'editor' })).body.access).toBe(4)
  })

  it('owner protections: the owner’s role never changes and owner is never assignable', async () => {
    const owner = await maya.patch('/api/settings/team/usr_maya', { role: 'admin' })
    expect(owner.status).toBe(403)
    expect(owner.body.error).toMatchObject({ code: 'FORBIDDEN', message: 'The workspace owner’s role can’t be changed.' })
    const sam = await e2e.login('usr_sam')
    expect((await sam.patch('/api/settings/team/usr_maya', { role: 'viewer' })).status).toBe(403)
    expect((await maya.patch('/api/settings/team/usr_lena', { role: 'owner' })).status).toBe(400)
  })

  it('unknown, removed and foreign ids → 404', async () => {
    for (const id of ['usr_nobody', 'usr_daniel', 'usr_other', 'inv_fx_nope']) {
      const res = await maya.patch(`/api/settings/team/${id}`, { role: 'viewer' })
      expect(res.status, id).toBe(404)
    }
    expect((await maya.patch('/api/settings/team/bad%20id', { role: 'viewer' })).status).toBe(400)
  })
})

describe('#55 resend · #55b link · #55c accept', () => {
  beforeAll(reseed)

  it('resend rotates the token, bumps lastSentAt and emails the fresh link', async () => {
    const before = await e2e.prisma.invite.findUniqueOrThrow({ where: { id: 'inv_alex' } })
    const res = await maya.post('/api/settings/team/invites/inv_alex/resend')
    expect(res.status).toBe(200)
    const { inviteUrl, ...member } = res.body
    expect(member).toEqual(SEED_TEAM[5])
    expect(inviteUrl).toMatch(/^http:\/\/localhost:5173\/join\//)
    const after = await e2e.prisma.invite.findUniqueOrThrow({ where: { id: 'inv_alex' } })
    expect(after.tokenHash).not.toBe(before.tokenHash)
    expect(after.tokenHash).toBe(sha256Hex(tokenOf(inviteUrl)))
    expect(after.lastSentAt.toISOString()).toBe('2025-11-21T15:40:00.000Z')
    expect(after.invitedAt.toISOString()).toBe('2025-11-20T15:00:00.000Z')
    expect(outboxFor('alex@agency.io').at(-1)?.meta.url).toBe(inviteUrl)
  })

  it('link mints a fresh token (old links stop working); members have no link', async () => {
    const first = await maya.post('/api/settings/team/invites/inv_alex/link')
    expect(first.status).toBe(200)
    expect(Object.keys(first.body)).toEqual(['url'])
    const second = await maya.post('/api/settings/team/invites/inv_alex/link')
    expect(second.body.url).not.toBe(first.body.url)
    expect((await e2e.anon.post('/api/invites/accept', { token: tokenOf(first.body.url) })).status).toBe(404)
    expect((await maya.post('/api/settings/team/invites/usr_lena/link')).status).toBe(404)
    // Minting a link rotates the token, so it is never served on GET (REVIEW F21).
    expect((await maya.get('/api/settings/team/invites/inv_alex/link')).status).toBe(404)
  })

  it('accept (signed out, new user) → member with the invite’s role and access, session cookie, single use', async () => {
    const { url } = (await maya.post('/api/settings/team/invites/inv_alex/link')).body
    const res = await e2e.anon.post('/api/invites/accept', { token: tokenOf(url) })
    expect(res.status).toBe(204)
    const cookie = sessionCookieFrom(res)
    expect(cookie).toBeDefined()
    const alex = new TestClient(e2e.app.getHttpServer() as never, cookie)
    const session = SessionSchema.parse((await alex.get('/api/session')).body)
    expect(session).toMatchObject({ user: { name: 'Alex', email: 'alex@agency.io' }, workspace: { id: WS, members: 6 }, role: 'editor' })
    const team = (await maya.get('/api/settings/team')).body as { id: string; email: string; access: unknown; lastActive: string; invite?: unknown }[]
    const row = team.find((m) => m.email === 'alex@agency.io')!
    expect(row).toMatchObject({ name: 'Alex', initials: 'A', role: 'editor', access: 3, lastActive: 'Now' })
    expect(row.invite).toBeUndefined()
    expect(team.some((m) => m.id === 'inv_alex')).toBe(false)
    expect((await e2e.anon.post('/api/invites/accept', { token: tokenOf(url) })).status).toBe(404)
  })

  it('accept (signed in) must match the invite email; an existing user of another workspace joins', async () => {
    const invite = (await maya.post('/api/settings/team/invites', { email: 'olivia@other.co', role: 'viewer' })).body
    const { url } = (await maya.post(`/api/settings/team/invites/${invite.id}/link`)).body
    const lena = await e2e.login('usr_lena')
    const mismatch = await lena.post('/api/invites/accept', { token: tokenOf(url) })
    expect(mismatch.status).toBe(403)
    expect(mismatch.body.error.message).toBe('This invite was sent to olivia@other.co. Sign in with that Google account to accept it.')
    const olivia = await e2e.login('usr_other')
    expect((await olivia.post('/api/invites/accept', { token: tokenOf(url) })).status).toBe(204)
    const m = await e2e.prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: WS, userId: 'usr_other' } } })
    expect(m).toMatchObject({ role: 'viewer', accessAll: true, removedAt: null })
  })

  it('a removed member accepting comes back (same membership row), without a new session', async () => {
    const invite = (await maya.post('/api/settings/team/invites', { email: 'daniel@northwind.studio', role: 'contributor' })).body
    const { url } = (await maya.post(`/api/settings/team/invites/${invite.id}/link`)).body
    const res = await e2e.anon.post('/api/invites/accept', { token: tokenOf(url) })
    expect(res.status).toBe(204)
    expect(sessionCookieFrom(res)).toBeUndefined()
    const m = await e2e.prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: WS, userId: 'usr_daniel' } } })
    expect(m).toMatchObject({ role: 'contributor', removedAt: null })
  })

  it('bad tokens → 400 / 404', async () => {
    expect((await e2e.anon.post('/api/invites/accept', { token: 'short' })).status).toBe(400)
    expect((await e2e.anon.post('/api/invites/accept', { token: 'x'.repeat(43) })).status).toBe(404)
  })
})

describe('#54 remove', () => {
  beforeAll(reseed)

  it('member → 204, loses access right away, members count drops; history kept', async () => {
    const jonas = await e2e.login('usr_jonas')
    expect((await jonas.get('/api/session')).status).toBe(200)
    const res = await maya.delete('/api/settings/team/usr_jonas')
    expect(res.status).toBe(204)
    expect((await jonas.get('/api/session')).status).toBe(401)
    const team = (await maya.get('/api/settings/team')).body as { id: string }[]
    expect(team.map((m) => m.id)).toEqual(['usr_maya', 'usr_lena', 'usr_sam', 'usr_priya', 'inv_alex'])
    expect((await maya.get('/api/session')).body.workspace.members).toBe(4)
    const m = await e2e.prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: WS, userId: 'usr_jonas' } } })
    expect(m.removedAt?.toISOString()).toBe('2025-11-21T15:40:00.000Z')
    expect((await maya.delete('/api/settings/team/usr_jonas')).status).toBe(404)
  })

  it('invite → 204 revoked; its link stops working', async () => {
    const { url } = (await maya.post('/api/settings/team/invites/inv_alex/link')).body
    expect((await maya.delete('/api/settings/team/inv_alex')).status).toBe(204)
    expect((await e2e.prisma.invite.findUniqueOrThrow({ where: { id: 'inv_alex' } })).revokedAt).not.toBeNull()
    expect((await e2e.anon.post('/api/invites/accept', { token: tokenOf(url) })).status).toBe(404)
    expect((await maya.post('/api/settings/team/invites/inv_alex/resend')).status).toBe(404)
    // The address can be invited again once revoked.
    expect((await maya.post('/api/settings/team/invites', { email: 'alex@agency.io', role: 'editor' })).status).toBe(201)
  })

  it('owner and self are protected; foreign ids 404', async () => {
    const owner = await maya.delete('/api/settings/team/usr_maya')
    expect(owner.status).toBe(403)
    expect(owner.body.error.message).toBe('The workspace owner can’t be removed.')
    const sam = await e2e.login('usr_sam')
    expect((await sam.delete('/api/settings/team/usr_maya')).status).toBe(403)
    const self = await sam.delete('/api/settings/team/usr_sam')
    expect(self.status).toBe(403)
    expect(self.body.error.message).toBe('You can’t remove yourself from the workspace.')
    expect((await maya.delete('/api/settings/team/usr_other')).status).toBe(404)
  })
})

/* ── Notifications, Slack, integrations ───────────────────────────── */

describe('#58 notifications · #59 Slack · #62 publishing defaults', () => {
  beforeAll(reseed)

  it('toggle one cell → the event; GET reflects it', async () => {
    const res = await maya.patch('/api/me/notifications/events/post_upcoming', { channel: 'email', on: true })
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).toBe(JSON.stringify({ ...SEED_NOTIFICATIONS.events[2], channels: { inApp: false, email: true, slack: false } }))
    const events = (await maya.get('/api/me/notifications')).body.events as { id: string; channels: object }[]
    expect(events.find((e) => e.id === 'post_upcoming')?.channels).toEqual({ inApp: false, email: true, slack: false })
  })

  it('a member without stored prefs sees catalog defaults; their first toggle keeps the other defaults; Maya unaffected', async () => {
    const jonas = await e2e.login('usr_jonas')
    expect((await jonas.get('/api/me/notifications')).body.events.map((e: { channels: object }) => e.channels)).toEqual(SEED_NOTIFICATIONS.events.map((e) => e.channels))
    const res = await jonas.patch('/api/me/notifications/events/drive_issue', { channel: 'slack', on: true })
    expect(res.body.channels).toEqual({ inApp: true, email: true, slack: true })
    expect((await maya.get('/api/me/notifications')).body.events[4].channels).toEqual({ inApp: true, email: true, slack: false })
  })

  it('unknown event → 404; bad channel → 400', async () => {
    expect((await maya.patch('/api/me/notifications/events/nope', { channel: 'email', on: true })).status).toBe(404)
    expect((await maya.patch('/api/me/notifications/events/post_upcoming', { channel: 'sms', on: true })).status).toBe(400)
    expect((await maya.patch('/api/me/notifications/events/post_upcoming', { channel: 'email' })).status).toBe(400)
  })

  it('Slack channel → { channel, workspace }; must be a listed channel', async () => {
    const res = await maya.put('/api/settings/notifications/slack', { channel: '#marketing' })
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).toBe(JSON.stringify({ channel: '#marketing', workspace: 'Northwind HQ' }))
    expect((await maya.get('/api/me/notifications')).body.slack).toEqual({ channel: '#marketing', workspace: 'Northwind HQ' })
    const unknown = await maya.put('/api/settings/notifications/slack', { channel: '#random' })
    expect(unknown.status).toBe(422)
    expect(unknown.body.error.message).toBe('Relay can’t post to #random. Pick a channel from the list.')
    expect((await maya.put('/api/settings/notifications/slack', { channel: 'marketing' })).status).toBe(400)
  })

  it('publishing defaults → all three; integrations and session follow', async () => {
    const res = await maya.patch('/api/settings/publishing-defaults', { key: 'stagger', on: false })
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).toBe(JSON.stringify({ autoRetry: true, stagger: false, requireApproval: true }))
    expect((await maya.get('/api/settings/integrations')).body.defaults).toEqual({ autoRetry: true, stagger: false, requireApproval: true })
    expect((await maya.get('/api/session')).body.workspace.stagger).toBe(false)
    expect((await maya.patch('/api/settings/publishing-defaults', { key: 'requireApproval', on: false })).body).toEqual({ autoRetry: true, stagger: false, requireApproval: false })
    expect((await maya.patch('/api/settings/publishing-defaults', { key: 'nope', on: true })).status).toBe(400)
  })

  it('integrations follow account changes (a removed account drops out of the counts)', async () => {
    await e2e.prisma.socialAccount.update({ where: { id: 'acc_yt_archive' }, data: { deletedAt: new Date('2025-11-21T15:00:00Z') } })
    const yt = ((await maya.get('/api/settings/integrations')).body.platforms as { platform: string; summary: string }[]).find((p) => p.platform === 'youtube')
    expect(yt?.summary).toBe('1 channel')
  })
})

/* ── Roles ────────────────────────────────────────────────────────── */

describe('roles', () => {
  let clients: Record<'viewer' | 'contributor' | 'editor' | 'admin', TestClient>

  beforeAll(async () => {
    await reseed()
    clients = { viewer: await e2e.login('usr_jonas'), contributor: await e2e.login('usr_priya'), editor: await e2e.login('usr_lena'), admin: await e2e.login('usr_sam') }
  })

  const adminOnly: [string, (c: TestClient) => ReturnType<TestClient['get']>][] = [
    ['PUT workspace', (c) => c.put('/api/settings/workspace', SEED_WORKSPACE)],
    ['POST invite', (c) => c.post('/api/settings/team/invites', { email: 'role@test.io', role: 'viewer' })],
    ['PATCH role', (c) => c.patch('/api/settings/team/usr_priya', { role: 'viewer' })],
    ['DELETE member', (c) => c.delete('/api/settings/team/inv_alex')],
    ['resend', (c) => c.post('/api/settings/team/invites/inv_alex/resend')],
    ['link', (c) => c.post('/api/settings/team/invites/inv_alex/link')],
    ['PUT slack', (c) => c.put('/api/settings/notifications/slack', { channel: '#alerts' })],
    ['PATCH defaults', (c) => c.patch('/api/settings/publishing-defaults', { key: 'autoRetry', on: false })],
  ]

  it('viewer, contributor and editor get 403 on every admin mutation; nothing changes', async () => {
    for (const role of ['viewer', 'contributor', 'editor'] as const) {
      for (const [name, call] of adminOnly) {
        const res = await call(clients[role])
        expect(res.status, `${role} ${name}`).toBe(403)
        expect(res.body.error.code).toBe('FORBIDDEN')
      }
    }
    expect((await maya.get('/api/settings/team')).body).toEqual(SEED_TEAM.map((m) => (m.id === 'usr_maya' ? m : { ...m, lastActive: ['usr_jonas', 'usr_priya', 'usr_lena', 'usr_sam'].includes(m.id) ? 'Now' : m.lastActive })))
    expect((await maya.get('/api/settings/workspace')).body).toEqual(SEED_WORKSPACE)
  })

  it('every role reads all settings and edits its own profile and notifications', async () => {
    for (const role of ['viewer', 'contributor', 'editor', 'admin'] as const) {
      const c = clients[role]
      for (const path of ['/api/settings/workspace', '/api/settings/team', '/api/me/profile', '/api/me/notifications', '/api/settings/notifications/slack/channels', '/api/settings/integrations']) {
        expect((await c.get(path)).status, `${role} GET ${path}`).toBe(200)
      }
      expect((await c.patch('/api/me/notifications/events/team_activity', { channel: 'email', on: true })).status, role).toBe(200)
      const profile = (await c.get('/api/me/profile')).body
      expect((await c.put('/api/me/profile', profile)).status, role).toBe(200)
    }
  })

  it('admin may run every admin mutation', async () => {
    const sam = clients.admin
    expect((await sam.put('/api/settings/workspace', { ...SEED_WORKSPACE, name: 'Northwind' })).status).toBe(200)
    expect((await sam.post('/api/settings/team/invites', { email: 'role@test.io', role: 'viewer' })).status).toBe(201)
    expect((await sam.patch('/api/settings/team/usr_priya', { role: 'viewer' })).status).toBe(200)
    expect((await sam.post('/api/settings/team/invites/inv_alex/resend')).status).toBe(200)
    expect((await sam.post('/api/settings/team/invites/inv_alex/link')).status).toBe(200)
    expect((await sam.put('/api/settings/notifications/slack', { channel: '#alerts' })).status).toBe(200)
    expect((await sam.patch('/api/settings/publishing-defaults', { key: 'autoRetry', on: false })).status).toBe(200)
    expect((await sam.delete('/api/settings/team/inv_alex')).status).toBe(204)
    // Invited by Sam → "Invited by Sam · Today".
    const row = ((await sam.get('/api/settings/team')).body as { email: string; invite?: object; you?: boolean; id: string }[]).find((m) => m.email === 'role@test.io')
    expect(row?.invite).toEqual({ by: 'Sam', on: 'Today' })
  })

  it('unauthenticated → 401', async () => {
    expect((await e2e.anon.get('/api/settings/team')).status).toBe(401)
    expect((await e2e.anon.get('/api/me/profile')).status).toBe(401)
  })
})

describe('tenancy', () => {
  beforeAll(reseed)

  it('ids of another workspace are 404 on every id-taking endpoint', async () => {
    await e2e.prisma.invite.create({ data: { id: 'inv_fx_settings_other', workspaceId: 'ws_other', email: 'x@other.co', role: 'editor', invitedById: 'usr_other', tokenHash: 'fx-settings-other' } })
    for (const id of ['usr_other', 'inv_fx_settings_other']) {
      expect((await maya.patch(`/api/settings/team/${id}`, { role: 'viewer' })).status, id).toBe(404)
      expect((await maya.delete(`/api/settings/team/${id}`)).status, id).toBe(404)
      expect((await maya.post(`/api/settings/team/invites/${id}/resend`)).status, id).toBe(404)
      expect((await maya.post(`/api/settings/team/invites/${id}/link`)).status, id).toBe(404)
    }
    const other = await e2e.prisma.invite.findUniqueOrThrow({ where: { id: 'inv_fx_settings_other' } })
    expect(other).toMatchObject({ role: 'editor', revokedAt: null, tokenHash: 'fx-settings-other' })
    const olivia = await e2e.login('usr_other')
    expect((await olivia.get('/api/settings/team')).body.map((m: { id: string }) => m.id)).toEqual(['usr_other', 'inv_fx_settings_other'])
    expect((await olivia.get('/api/settings/integrations')).body.platforms[0].summary).toBe('1 account')
  })
})
