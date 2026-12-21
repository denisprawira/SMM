import { SessionSchema } from '@smm/shared'
import { DriveConnectResultSchema, DriveFolderSchema, DriveFoldersSchema, DriveImagesSchema, DriveListingSchema, DriveStateSchema, DriveSyncResultSchema } from '@smm/shared/drive'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { QUEUES, type Queues } from '../../src/infra/queue/queue.module.js'
import { QUEUE } from '../../src/infra/queue/queue-names.js'
import { DriveIndexService } from '../../src/modules/drive/drive-index.service.js'
import { MediaTokenService } from '../../src/modules/drive/media-token.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import type { TestClient } from '../helpers/auth.js'
import { fixturePost } from '../helpers/fixtures.js'

// Producers only: no worker runs the index / publish jobs these tests enqueue, so assertions never race one.
vi.hoisted(() => {
  process.env.APP_ROLE = 'api'
})

const NOW = Date.parse('2025-11-21T15:40:00.000Z')
const WS = 'ws_northwind'
const CONN = 'dc_northwind'
const LIBRARY_ORDER = ['f_autumn', 'f_studio', 'f_fabric', 'f_holiday', 'f_packaging', 'f_founders', 'f_night', 'f_flatlay', 'f_lena', 'f_store', 'f_spring', 'f_seams', 'f_color', 'f_casting', 'f_linen']
const FOLDER_ORDER = ['root', 'northwind', 'content-2025', 'november', 'reels', 'youtube-long-form', 'stills', 'october', 'september', 'raw-footage', 'brand-assets']
const PICKER = [
  { id: 'drv_logo_night', name: 'northwind-mark-dark.png', tone: 'night' },
  { id: 'drv_logo_sand', name: 'northwind-mark-sand.png', tone: 'sand' },
  { id: 'drv_logo_ocean', name: 'northwind-wave.png', tone: 'ocean' },
  { id: 'drv_portrait_studio', name: 'maya-portrait.jpg', tone: 'studio' },
  { id: 'drv_team_forest', name: 'team-offsite.jpg', tone: 'forest' },
  { id: 'drv_lookbook_berry', name: 'lookbook-cover.jpg', tone: 'berry' },
]
const count = (n: number) => n.toLocaleString('en-US')

let e2e: E2E
let maya: TestClient
let lena: TestClient // editor
let jonas: TestClient // viewer

beforeAll(async () => {
  e2e = await bootE2E()
  maya = await e2e.login()
  lena = await e2e.login('usr_lena')
  jonas = await e2e.login('usr_jonas')
})
afterAll(async () => {
  await e2e?.close()
})

/** A post (workspace ws_northwind) whose single target uses `driveFileId`. */
async function mediaPost(id: string, driveFileId: string, sizeMb: number, status: 'processing' | 'scheduled' | 'published', scheduledAt = new Date('2025-11-25T15:00:00Z')) {
  await e2e.prisma.post.create({
    data: {
      id,
      workspaceId: WS,
      title: `Fixture ${id}`,
      tone: 'ocean',
      timezone: 'America/New_York',
      createdById: 'usr_maya',
      media: { create: { position: 0, driveFileId, name: `${driveFileId}.bin`, kind: 'image', durationLabel: '', sizeMb, format: 'PNG' } },
      targets: { create: { id: `job_${id}`, workspaceId: WS, accountId: 'acc_tt_studio', platform: 'tiktok', position: 0, status, scheduledAt } },
    },
  })
}

describe('GET /api/drive (Drive page, Library source bar)', () => {
  it('returns the seeded connection with the Figma figures', async () => {
    const res = await maya.get('/api/drive')
    expect(res.status).toBe(200)
    const d = DriveStateSchema.parse(res.body)
    expect(d).toMatchObject({
      connected: true,
      email: 'maya@northwind.studio',
      connectedSince: 'Sep 12, 2025',
      connectedSinceIso: '2025-09-12T16:00:00.000Z',
      lastSyncedAt: NOW - 2 * 60_000,
      autoSync: 'Every 15 minutes',
      scope: 'Read-only (drive.readonly)',
      folderId: 'content-2025',
      storage: { usedTb: 1.24, totalTb: 2, videosGb: 864, imagesGb: 118, otherGb: 262 },
      folder: { id: 'content-2025', name: 'Content 2025', parentId: 'northwind', items: 3, counts: { videos: 312, images: 972, subfolders: 14 }, path: 'My Drive / Northwind / Content 2025' },
    })
    // "Files indexed 1,284", the Library count and the toasts ("Showing 1,284 files from …").
    expect(count(d.folder.counts.videos + d.folder.counts.images)).toBe('1,284')
    expect(`Showing ${count(d.folder.counts.videos + d.folder.counts.images)} files from ${d.folder.path}.`).toBe('Showing 1,284 files from My Drive / Northwind / Content 2025.')
  })

  it('the session sidebar card agrees (1.24 TB of 2 TB, 62 %)', async () => {
    const s = SessionSchema.parse((await maya.get('/api/session')).body)
    expect(s.drive).toEqual({ email: 'maya@northwind.studio', usedTb: 1.24, totalTb: 2, connected: true })
    expect(Math.round((s.drive.usedTb / s.drive.totalTb) * 100)).toBe(62)
  })

  it('"12 scheduled posts" with the canonical posts seed', async (ctx) => {
    const posts = await e2e.prisma.post.count({ where: { workspaceId: WS } })
    if (posts !== 64) ctx.skip() // canonical posts are seeded by the monitoring package (seed/posts.ts)
    expect((await maya.get('/api/drive')).body.scheduledPosts).toBe(12)
  })

  it('scheduledPosts counts upcoming posts with Drive media only', async () => {
    const before = (await maya.get('/api/drive')).body.scheduledPosts as number
    const future = new Date('2025-11-25T15:00:00Z')
    const past = new Date('2025-11-20T15:00:00Z')
    await fixturePost(e2e.prisma, { id: 'post_fx_up1', targets: [{ id: 'job_fx_up1', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'scheduled', scheduledAt: future }] })
    await fixturePost(e2e.prisma, {
      id: 'post_fx_up2',
      targets: [
        { id: 'job_fx_up2a', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'scheduled', scheduledAt: future, pausedReason: 'account_disconnected' },
        { id: 'job_fx_up2b', accountId: 'acc_ig_studio', platform: 'instagram', status: 'cancelled', scheduledAt: future, cancelledFrom: 'scheduled' },
      ],
    })
    // Not upcoming: already going out, in the past, deleted.
    await fixturePost(e2e.prisma, {
      id: 'post_fx_out',
      targets: [
        { id: 'job_fx_out_a', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'scheduled', scheduledAt: future },
        { id: 'job_fx_out_b', accountId: 'acc_ig_studio', platform: 'instagram', status: 'published', scheduledAt: past, publishedAt: past },
      ],
    })
    await fixturePost(e2e.prisma, { id: 'post_fx_past', targets: [{ id: 'job_fx_past', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'scheduled', scheduledAt: past }] })
    await fixturePost(e2e.prisma, { id: 'post_fx_del', deletedAt: past, targets: [{ id: 'job_fx_del', accountId: 'acc_tt_studio', platform: 'tiktok', status: 'scheduled', scheduledAt: future }] })
    expect((await maya.get('/api/drive')).body.scheduledPosts).toBe(before + 2)
    await e2e.prisma.post.deleteMany({ where: { id: { in: ['post_fx_up1', 'post_fx_up2', 'post_fx_out', 'post_fx_past', 'post_fx_del'] } } })
  })

  it('requires a session', async () => {
    expect((await e2e.anon.get('/api/drive')).status).toBe(401)
  })
})

describe('folders, listings, files, images (Browse dialog, Change folder, picker)', () => {
  it('#15 whole tree depth-first, counts verbatim', async () => {
    const res = await jonas.get('/api/drive/folders')
    expect(res.status).toBe(200)
    const folders = DriveFoldersSchema.parse(res.body)
    expect(folders.map((f) => f.id)).toEqual(FOLDER_ORDER)
    expect(folders.find((f) => f.id === 'brand-assets')).toEqual({ id: 'brand-assets', name: 'Brand assets', parentId: 'northwind', items: 214, counts: { videos: 3, images: 211, subfolders: 2 } })
    // Change-folder options "N files" (videos + images): Northwind 2,206 · Content 2025 1,284 · November 530 · …
    expect(folders.slice(1).map((f) => `${f.name} ${count(f.counts.videos + f.counts.images)}`)).toEqual([
      'Northwind 2,206',
      'Content 2025 1,284',
      'November 530',
      'Reels — 9×16 24',
      'YouTube long-form 8',
      'Stills 61',
      'October 422',
      'September 332',
      'Raw footage 96',
      'Brand assets 214',
    ])
  })

  it('#16 the default Browse folder (November)', async () => {
    const l = DriveListingSchema.parse((await maya.get('/api/drive/listings/november')).body)
    expect(l.id).toBe('november')
    expect(l.title).toBe('November')
    expect(l.chain).toEqual([
      { id: 'root', name: 'My Drive' },
      { id: 'northwind', name: 'Northwind' },
      { id: 'content-2025', name: 'Content 2025' },
      { id: 'november', name: 'November' },
    ])
    expect(l.folders.map((f) => `${f.name} · ${f.items} items`)).toEqual(['Reels — 9×16 · 24 items', 'YouTube long-form · 8 items', 'Stills · 61 items'])
    expect(l.files.map((f) => f.id)).toEqual(['f_autumn', 'f_studio', 'f_holiday', 'f_packaging', 'f_night', 'f_flatlay', 'f_lena', 'f_casting'])
    expect(l.files[0]).toEqual({
      id: 'f_autumn',
      name: 'autumn_lookbook_reel_v3.mp4',
      kind: 'video',
      tone: 'sunset',
      folderId: 'november',
      durationSec: 42,
      sizeMb: 248,
      modified: '2025-11-19',
      modifiedBy: 'Lena Ortiz',
      width: 1080,
      height: 1920,
      format: 'MP4',
      codecs: 'H.264 · AAC',
      starred: true,
    })
  })

  it('#16 other folders and the views', async () => {
    const get = async (id: string) => DriveListingSchema.parse((await maya.get(`/api/drive/listings/${id}`)).body)
    const root = await get('root')
    expect(root.chain).toEqual([{ id: 'root', name: 'My Drive' }])
    expect(root.folders.map((f) => f.id)).toEqual(['northwind'])
    expect(root.files).toEqual([])
    expect((await get('content-2025')).folders.map((f) => f.id)).toEqual(['november', 'october', 'september'])
    expect((await get('october')).files.map((f) => f.id)).toEqual(['f_store', 'f_spring'])
    expect((await get('stills')).files.map((f) => f.id)).toEqual(['f_color', 'f_linen'])
    expect((await get('raw-footage')).files.map((f) => f.id)).toEqual(['f_raw_lookbook', 'f_raw_studio'])
    // Brand assets also holds the 6 picker images (REVIEW W3-1: 8 files instead of the mock's 2).
    expect((await get('brand-assets')).files.map((f) => f.id)).toEqual(['f_brand_logo', 'f_brand_sting', ...PICKER.map((p) => p.id)])

    const recent = await get('recent')
    expect(recent).toMatchObject({ id: 'recent', title: 'Recent', chain: [{ id: 'recent', name: 'Recent' }], folders: [] })
    expect(recent.files.map((f) => f.id)).toEqual(['f_autumn', 'f_studio', 'f_fabric', 'f_holiday', 'f_packaging', 'f_founders', 'f_night', 'f_flatlay'])
    const starred = await get('starred')
    expect(starred.title).toBe('Starred')
    expect(starred.files.map((f) => f.id)).toEqual(['f_autumn', 'f_founders'])
    const shared = await get('shared')
    expect(shared).toEqual({ id: 'shared', title: 'Shared with me', chain: [{ id: 'shared', name: 'Shared with me' }], folders: [], files: [] })
  })

  it('#16 unknown folder → 404, malformed id → 400', async () => {
    const res = await maya.get('/api/drive/listings/nope')
    expect(res.status).toBe(404)
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'No Drive folder with id “nope”.' })
    expect((await maya.get('/api/drive/listings/a.b')).status).toBe(400)
  })

  it('#17 files by id: input order, unknown omitted, ≤ 200', async () => {
    const res = await maya.get('/api/drive/files?ids=f_holiday,nope,f_autumn,f_studio,f_autumn')
    expect(res.status).toBe(200)
    expect(res.body.map((f: { id: string }) => f.id)).toEqual(['f_holiday', 'f_autumn', 'f_studio'])
    // Selection total "1.04 GB" (248 + 612 + 182 MB).
    const mb = (res.body as { sizeMb: number }[]).reduce((s, f) => s + f.sizeMb, 0)
    expect(`${(mb / 1000).toFixed(2)} GB`).toBe('1.04 GB')
    expect((await maya.get('/api/drive/files')).body).toEqual([])
    const many = Array.from({ length: 201 }, (_, i) => `f_${i}`).join(',')
    expect((await maya.get(`/api/drive/files?ids=${many}`)).status).toBe(400)
  })

  it('#18 picker images (6, Brand assets path)', async () => {
    const res = await jonas.get('/api/drive/images')
    expect(res.status).toBe(200)
    expect(DriveImagesSchema.parse(res.body)).toEqual({ path: 'My Drive / Northwind / Brand assets', images: PICKER })
  })
})

describe('GET /api/library/files (#23b)', () => {
  it('lists the content folder subtree, newest first (15 files in order)', async () => {
    const res = await jonas.get('/api/library/files')
    expect(res.status).toBe(200)
    expect(res.body.map((f: { id: string }) => f.id)).toEqual(LIBRARY_ORDER)
    const kinds = (res.body as { kind: string }[]).map((f) => f.kind)
    expect(kinds.filter((k) => k === 'video')).toHaveLength(11)
    expect(kinds.filter((k) => k === 'image')).toHaveLength(4)
  })

  it('takes another folder of the index; unknown → 404', async () => {
    const res = await maya.get('/api/library/files?folderId=november')
    expect(res.body.map((f: { id: string }) => f.id)).toEqual(LIBRARY_ORDER.filter((id) => !['f_store', 'f_spring'].includes(id)))
    expect((await maya.get('/api/library/files?folderId=reels')).body.map((f: { id: string }) => f.id)).toEqual(['f_fabric'])
    expect((await maya.get('/api/library/files?folderId=nope')).status).toBe(404)
  })
})

describe('POST /api/drive/sync (#22)', () => {
  it('re-indexes with no changes in the sandbox and stamps lastSyncedAt', async () => {
    const res = await lena.post('/api/drive/sync')
    expect(res.status).toBe(200)
    const d = DriveSyncResultSchema.parse(res.body)
    expect(d.changes).toBe(0)
    expect(d.lastSyncedAt).toBe(NOW)
    expect(d.storage).toEqual({ usedTb: 1.24, totalTb: 2, videosGb: 864, imagesGb: 118, otherGb: 262 })
    // Toast: "1,284 files · no changes since the last sync."
    expect(`${count(d.folder.counts.videos + d.folder.counts.images)} files · no changes since the last sync.`).toBe('1,284 files · no changes since the last sync.')
    expect((await maya.get('/api/drive/folders')).body.find((f: { id: string }) => f.id === 'content-2025').counts).toEqual({ videos: 312, images: 972, subfolders: 14 })
  })

  it('index jobs (connect / subtree / periodic) leave the seeded index untouched', async () => {
    const index = e2e.get(DriveIndexService)
    expect(await index.run({ kind: 'subtree', connectionId: CONN, folderId: 'content-2025' })).toBe(0)
    expect(await index.run({ kind: 'connect', connectionId: CONN })).toBe(0)
    expect(await index.run({ kind: 'changes', connectionId: CONN })).toBe(0)
    expect(await index.run({ kind: 'all' })).toBe(0)
    const d = DriveStateSchema.parse((await maya.get('/api/drive')).body)
    expect(d.storage).toEqual({ usedTb: 1.24, totalTb: 2, videosGb: 864, imagesGb: 118, otherGb: 262 })
    expect(d.folder.counts).toEqual({ videos: 312, images: 972, subfolders: 14 })
    expect(await e2e.prisma.driveFile.count({ where: { connectionId: CONN } })).toBe(25)
  })
})

describe('PUT /api/drive/folder (#23)', () => {
  it('validates: views, My Drive, unknown folders', async () => {
    for (const id of ['recent', 'starred', 'shared']) {
      const res = await maya.put('/api/drive/folder', { folderId: id })
      expect(res.status).toBe(400)
    }
    const root = await maya.put('/api/drive/folder', { folderId: 'root' })
    expect(root.status).toBe(400)
    expect(root.body.error.message).toBe('Pick a folder inside My Drive, not My Drive itself.')
    expect((await maya.put('/api/drive/folder', { folderId: 'nope' })).status).toBe(404)
    expect((await maya.put('/api/drive/folder', {})).status).toBe(400)
  })

  it('points the Library at another folder and queues its index', async () => {
    const queues = e2e.get<Queues>(QUEUES)
    const waiting = await queues[QUEUE.driveIndex].getWaitingCount()
    const res = await maya.put('/api/drive/folder', { folderId: 'november' })
    expect(res.status).toBe(200)
    const d = DriveStateSchema.parse(res.body)
    expect(d.folderId).toBe('november')
    expect(d.folder.path).toBe('My Drive / Northwind / Content 2025 / November')
    expect(d.lastSyncedAt).toBe(NOW)
    // Toast: "The Library now lists media in My Drive / Northwind / Content 2025 / November."
    expect(count(d.folder.counts.videos + d.folder.counts.images)).toBe('530')
    expect(await queues[QUEUE.driveIndex].getWaitingCount()).toBe(waiting + 1)
    expect((await maya.get('/api/library/files')).body).toHaveLength(13)
    expect((await maya.put('/api/drive/folder', { folderId: 'content-2025' })).body.folderId).toBe('content-2025')
  })
})

describe('roles', () => {
  it('viewers read but cannot change anything', async () => {
    expect((await jonas.get('/api/drive')).status).toBe(200)
    expect((await jonas.post('/api/drive/sync')).status).toBe(403)
    expect((await jonas.put('/api/drive/folder', { folderId: 'november' })).status).toBe(403)
    expect((await jonas.post('/api/drive/disconnect')).status).toBe(403)
    expect((await jonas.post('/api/drive/connect', {})).status).toBe(403)
  })

  it('editors can sync; connect, disconnect and the folder are admin-only', async () => {
    expect((await lena.post('/api/drive/sync')).status).toBe(200)
    expect((await lena.put('/api/drive/folder', { folderId: 'november' })).status).toBe(403)
    expect((await lena.post('/api/drive/disconnect')).status).toBe(403)
    expect((await lena.post('/api/drive/connect', {})).status).toBe(403)
  })

  it('mutations need the allowed Origin (CSRF)', async () => {
    const res = await request(e2e.app.getHttpServer()).post('/api/drive/sync').set('Cookie', maya.cookie!)
    expect(res.status).toBe(403)
  })
})

describe('disconnect (#21) and reconnect (#19)', () => {
  it('disconnect pauses scheduled Drive posts and keeps the account details', async () => {
    await mediaPost('post_fx_pause', 'f_autumn', 248, 'scheduled')
    const before = DriveStateSchema.parse((await maya.get('/api/drive')).body)
    const res = await maya.post('/api/drive/disconnect')
    expect(res.status).toBe(200)
    const d = DriveStateSchema.parse(res.body)
    expect(d).toMatchObject({ connected: false, email: 'maya@northwind.studio', connectedSince: 'Sep 12, 2025', folderId: 'content-2025', storage: before.storage, scheduledPosts: before.scheduledPosts })
    // Toast / banner: "N scheduled posts are paused until you reconnect."
    expect(d.scheduledPosts).toBeGreaterThan(0)
    const t = await e2e.prisma.publishTarget.findUniqueOrThrow({ where: { id: 'job_post_fx_pause' } })
    expect(t).toMatchObject({ status: 'scheduled', pausedReason: 'drive_disconnected' })
    expect(await e2e.prisma.targetEvent.count({ where: { targetId: 'job_post_fx_pause', type: 'paused' } })).toBe(1)
    const conn = await e2e.prisma.driveConnection.findUniqueOrThrow({ where: { id: CONN } })
    expect(conn).toMatchObject({ connected: false, accessTokenEnc: null, refreshTokenEnc: null, tokenExpiresAt: null })
    expect(conn.disconnectedAt?.getTime()).toBe(NOW)
    expect(SessionSchema.parse((await maya.get('/api/session')).body).drive.connected).toBe(false)
  })

  it('while disconnected: GET /api/drive is 200, everything else 409 DRIVE_NOT_CONNECTED', async () => {
    expect((await maya.get('/api/drive')).status).toBe(200)
    for (const res of [
      await maya.get('/api/drive/folders'),
      await maya.get('/api/drive/listings/november'),
      await maya.get('/api/drive/listings/recent'),
      await maya.get('/api/drive/files?ids=f_autumn'),
      await maya.get('/api/drive/images'),
      await maya.get('/api/library/files'),
      await maya.post('/api/drive/sync'),
      await maya.put('/api/drive/folder', { folderId: 'november' }),
      await maya.post('/api/drive/disconnect'),
    ]) {
      expect(res.status).toBe(409)
      expect(res.body.error.code).toBe('DRIVE_NOT_CONNECTED')
    }
  })

  it('sandbox connect completes at once, keeps connectedSince and the folder, resumes paused posts', async () => {
    const queues = e2e.get<Queues>(QUEUES)
    const waiting = await queues[QUEUE.driveIndex].getWaitingCount()
    const res = await maya.post('/api/drive/connect', { popup: true })
    expect(res.status).toBe(200)
    const r = DriveConnectResultSchema.parse(res.body)
    expect(r.authorizeUrl).toBeNull()
    expect(r.state).toMatchObject({ connected: true, email: 'maya@northwind.studio', connectedSince: 'Sep 12, 2025', folderId: 'content-2025', lastSyncedAt: NOW })
    expect(await e2e.prisma.publishTarget.findUniqueOrThrow({ where: { id: 'job_post_fx_pause' } })).toMatchObject({ status: 'scheduled', pausedReason: null })
    expect(await e2e.prisma.targetEvent.count({ where: { targetId: 'job_post_fx_pause', type: 'resumed' } })).toBe(1)
    const conn = await e2e.prisma.driveConnection.findUniqueOrThrow({ where: { id: CONN } })
    expect(conn.accessTokenEnc).not.toBeNull()
    expect(conn.disconnectedAt).toBeNull()
    expect(await queues[QUEUE.driveIndex].getWaitingCount()).toBe(waiting + 1)
    expect((await maya.get('/api/library/files')).body.map((f: { id: string }) => f.id)).toEqual(LIBRARY_ORDER)
    // The OAuth state of a sandbox connect is consumed right away.
    expect(await e2e.prisma.oAuthState.count({ where: { purpose: 'drive', consumedAt: null } })).toBe(0)
    await e2e.prisma.post.delete({ where: { id: 'post_fx_pause' } })
  })

  it('the OAuth callback rejects unknown / unbound states', async () => {
    const res = await e2e.anon.get('/api/drive/oauth/callback?code=x&state=AAAAAAAAAAAAAAAAAAAAAAAA')
    expect(res.status).toBe(200)
    expect(res.text).toContain('relay:drive-connected')
    expect(res.text).toContain('"ok":false')
  })
})

describe('GET /api/media/:token (#23c)', () => {
  let tokens: MediaTokenService
  beforeAll(async () => {
    tokens = e2e.get(MediaTokenService)
    await mediaPost('post_fx_media', 'drv_logo_night', 0.4, 'processing')
    await mediaPost('post_fx_media_idle', 'drv_logo_night', 0.4, 'published')
    await mediaPost('post_fx_media_gen', 'gen_fx_media', 2.5, 'processing')
  })
  const url = (fileId: string, targetId: string, ttl?: number) => `/api/media/${tokens.mint({ workspaceId: WS, fileId, targetId }, ttl)}`

  it('streams the whole Drive file (no redirect, no-store)', async () => {
    const res = await e2e.anon.get(url('drv_logo_night', 'job_post_fx_media')).buffer(true)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('image/png')
    expect(res.headers['content-length']).toBe('400000')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['accept-ranges']).toBe('bytes')
    expect(res.headers.location).toBeUndefined()
    expect((res.body as Buffer).length).toBe(400_000)
  })

  it('honours Range (206) and rejects unsatisfiable ranges (416)', async () => {
    const res = await e2e.anon.get(url('drv_logo_night', 'job_post_fx_media')).set('Range', 'bytes=100-1123').buffer(true)
    expect(res.status).toBe(206)
    expect(res.headers['content-range']).toBe('bytes 100-1123/400000')
    expect((res.body as Buffer).length).toBe(1024)
    const bad = await e2e.anon.get(url('drv_logo_night', 'job_post_fx_media')).set('Range', 'bytes=400000-')
    expect(bad.status).toBe(416)
    expect(bad.headers['content-range']).toBe('bytes */400000')
  })

  it('serves generated seed files (gen_) from the post snapshot (REVIEW W3-3)', async () => {
    const res = await e2e.anon.get(url('gen_fx_media', 'job_post_fx_media_gen')).set('Range', 'bytes=-10').buffer(true)
    expect(res.status).toBe(206)
    expect(res.headers['content-range']).toBe('bytes 2499990-2499999/2500000')
  })

  it('rejects tampered and expired tokens (403)', async () => {
    const good = tokens.mint({ workspaceId: WS, fileId: 'drv_logo_night', targetId: 'job_post_fx_media' })
    const [body, sig] = good.split('.') as [string, string]
    const forged = Buffer.from(JSON.stringify({ ws: WS, fileId: 'f_founders', targetId: 'job_post_fx_media', exp: NOW + 3_600_000 })).toString('base64url')
    for (const t of [`${forged}.${sig}`, `${body}.${sig.slice(0, -2)}xx`, 'garbage', tokens.mint({ workspaceId: WS, fileId: 'drv_logo_night', targetId: 'job_post_fx_media' }, -1)]) {
      const res = await e2e.anon.get(`/api/media/${t}`)
      expect(res.status).toBe(403)
      expect(res.body.error.code).toBe('FORBIDDEN')
    }
  })

  it('only while the target is processing and the file is its media (404)', async () => {
    expect((await e2e.anon.get(url('drv_logo_night', 'job_post_fx_media_idle'))).status).toBe(404)
    expect((await e2e.anon.get(url('f_autumn', 'job_post_fx_media'))).status).toBe(404)
    expect((await e2e.anon.get(url('drv_logo_night', 'job_nope'))).status).toBe(404)
  })

  it('a disconnected Drive cannot be streamed (409)', async () => {
    await maya.post('/api/drive/disconnect')
    expect((await e2e.anon.get(url('drv_logo_night', 'job_post_fx_media'))).status).toBe(409)
    expect((await maya.post('/api/drive/connect', {})).status).toBe(200)
  })
})

describe('tenancy', () => {
  beforeAll(async () => {
    const conn = await e2e.prisma.driveConnection.create({
      data: { id: 'dc_fx_other', workspaceId: 'ws_other', connected: true, googleEmail: 'olivia@other.co', connectedSince: new Date('2025-10-01T12:00:00Z'), lastSyncedAt: new Date(NOW), contentFolderId: 'other-folder' },
    })
    await e2e.prisma.driveFolder.createMany({
      data: [
        { connectionId: conn.id, driveId: 'root', name: 'My Drive', parentDriveId: null, items: 1, videos: 1, images: 0, subfolders: 1, position: 0 },
        { connectionId: conn.id, driveId: 'other-folder', name: 'Other content', parentDriveId: 'root', items: 1, videos: 1, images: 0, subfolders: 0, position: 1 },
      ],
    })
    await e2e.prisma.driveFile.create({
      data: { connectionId: conn.id, driveId: 'f_fx_other', name: 'other.mp4', mimeType: 'video/mp4', kind: 'video', tone: 'ocean', parentDriveId: 'other-folder', durationSec: 10, sizeBytes: 1_000_000n, modifiedAt: new Date('2025-11-01T00:00:00Z'), modifiedByName: 'Olivia', width: 1080, height: 1920, format: 'MP4', indexOrder: 0 },
    })
  })

  it("another workspace's folders and files are 404 / omitted", async () => {
    expect((await maya.get('/api/drive/listings/other-folder')).status).toBe(404)
    expect((await maya.get('/api/library/files?folderId=other-folder')).status).toBe(404)
    expect((await maya.put('/api/drive/folder', { folderId: 'other-folder' })).status).toBe(404)
    expect((await maya.get('/api/drive/files?ids=f_fx_other')).body).toEqual([])
    const res = await e2e.anon.get(`/api/media/${e2e.get(MediaTokenService).mint({ workspaceId: WS, fileId: 'f_fx_other', targetId: 'job_post_fx_media' })}`)
    expect(res.status).toBe(404)
  })

  it('the other workspace sees only its own Drive', async () => {
    const olivia = await e2e.login('usr_other')
    const d = DriveStateSchema.parse((await olivia.get('/api/drive')).body)
    expect(d).toMatchObject({ connected: true, email: 'olivia@other.co', folderId: 'other-folder', folder: { path: 'My Drive / Other content' }, scheduledPosts: 0 })
    expect((await olivia.get('/api/library/files')).body.map((f: { id: string }) => f.id)).toEqual(['f_fx_other'])
    expect((await olivia.get('/api/drive/listings/november')).status).toBe(404)
    expect((await olivia.get('/api/drive/files?ids=f_autumn')).body).toEqual([])
  })
})

describe('editing: rename, trash, new folder (full drive scope)', () => {
  const READ_ONLY = 'openid email https://www.googleapis.com/auth/drive.readonly'
  const fileRow = (driveId: string) => e2e.prisma.driveFile.findUnique({ where: { connectionId_driveId: { connectionId: CONN, driveId } } })

  it('a read-only connection reports canEdit false and refuses every edit (403 DRIVE_READ_ONLY)', async () => {
    await e2e.prisma.driveConnection.update({ where: { id: CONN }, data: { scope: READ_ONLY } })
    expect(DriveStateSchema.parse((await maya.get('/api/drive')).body)).toMatchObject({ canEdit: false, scope: 'Read-only (drive.readonly)' })
    const attempts = [
      await maya.patch('/api/drive/files/f_autumn', { name: 'x.mp4' }),
      await maya.delete('/api/drive/files/f_autumn'),
      await maya.post('/api/drive/folders', { parentId: 'november', name: 'New' }),
      await maya.patch('/api/drive/folders/november', { name: 'Nov' }),
    ]
    for (const res of attempts) expect([res.status, res.body.error?.code]).toEqual([403, 'DRIVE_READ_ONLY'])
  })

  it('reconnecting grants the full scope (canEdit true)', async () => {
    const r = DriveConnectResultSchema.parse((await maya.post('/api/drive/connect', {})).body)
    expect(r.state).toMatchObject({ canEdit: true, scope: 'Full access (drive)' })
  })

  it('validates names, ids and roles', async () => {
    expect((await maya.patch('/api/drive/files/f_autumn', { name: '   ' })).status).toBe(400)
    expect((await maya.patch('/api/drive/files/f_autumn', { name: 'x'.repeat(256) })).status).toBe(400)
    expect((await maya.patch('/api/drive/files/f_nope', { name: 'a' })).status).toBe(404)
    expect((await maya.post('/api/drive/folders', { parentId: 'recent', name: 'x' })).status).toBe(400)
    expect((await maya.post('/api/drive/folders', { parentId: 'nope', name: 'x' })).status).toBe(404)
    expect((await maya.patch('/api/drive/folders/root', { name: 'x' })).status).toBe(400)
    expect((await jonas.patch('/api/drive/files/f_autumn', { name: 'a' })).status).toBe(403)
    expect((await jonas.delete('/api/drive/files/f_autumn')).status).toBe(403)
    expect((await jonas.post('/api/drive/folders', { parentId: 'november', name: 'x' })).status).toBe(403)
  })

  it('renames a file in Drive and in the index, keeping its folder', async () => {
    const before = await fileRow('f_autumn')
    const res = await lena.patch('/api/drive/files/f_autumn', { name: '  autumn_final.mp4 ' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id: 'f_autumn', name: 'autumn_final.mp4' })
    expect(await fileRow('f_autumn')).toMatchObject({ name: 'autumn_final.mp4', parentDriveId: before!.parentDriveId })
  })

  it('creates a folder (in the tree and the parent listing) and renames it', async () => {
    const res = await lena.post('/api/drive/folders', { parentId: 'november', name: 'December drafts' })
    expect(res.status).toBe(201)
    const folder = DriveFolderSchema.parse(res.body)
    expect(folder).toMatchObject({ name: 'December drafts', parentId: 'november', items: 0 })
    expect(DriveListingSchema.parse((await maya.get('/api/drive/listings/november')).body).folders.map((f) => f.id)).toContain(folder.id)
    expect(DriveFoldersSchema.parse((await maya.get('/api/drive/folders')).body).find((f) => f.id === 'november')?.counts.subfolders).toBeGreaterThan(0)
    const renamed = await lena.patch(`/api/drive/folders/${folder.id}`, { name: 'December' })
    expect(renamed.status).toBe(200)
    expect(renamed.body).toMatchObject({ id: folder.id, name: 'December', parentId: 'november' })
    expect((await maya.get(`/api/drive/listings/${folder.id}`)).body).toMatchObject({ title: 'December', files: [] })
  })

  it('refuses to trash a file a scheduled post uses (409), then moves it to the trash', async () => {
    await e2e.prisma.driveFile.create({
      data: { connectionId: CONN, driveId: 'f_fx_trash', name: 'old-cut.mp4', mimeType: 'video/mp4', kind: 'video', tone: 'ocean', parentDriveId: 'november', durationSec: 12, sizeBytes: 2_000_000n, modifiedAt: new Date('2025-11-02T00:00:00Z'), modifiedByName: 'Maya', width: 1080, height: 1920, format: 'MP4', indexOrder: 999 },
    })
    await mediaPost('post_fx_trash', 'f_fx_trash', 2, 'scheduled')
    const busy = await lena.delete('/api/drive/files/f_fx_trash')
    expect([busy.status, busy.body.error?.code]).toEqual([409, 'CONFLICT'])
    await e2e.prisma.post.delete({ where: { id: 'post_fx_trash' } })
    expect((await lena.delete('/api/drive/files/f_fx_trash')).status).toBe(204)
    expect(await fileRow('f_fx_trash')).toBeNull()
    expect((await lena.delete('/api/drive/files/f_fx_trash')).status).toBe(404)
  })

  it('device uploads can be renamed (contributor and above)', async () => {
    await e2e.prisma.localMedia.create({
      data: { id: 'loc_fx_rename', workspaceId: WS, name: 'IMG_0001.jpg', mimeType: 'image/jpeg', kind: 'image', tone: 'sand', sizeBytes: 1000n, width: 1080, height: 1080, format: 'JPG', storageKey: `${WS}/loc_fx_rename.jpg` },
    })
    const res = await lena.patch('/api/local-media/loc_fx_rename', { name: 'Launch teaser.jpg' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id: 'loc_fx_rename', name: 'Launch teaser.jpg', source: 'local' })
    expect((await jonas.patch('/api/local-media/loc_fx_rename', { name: 'x' })).status).toBe(403)
    expect((await lena.patch('/api/local-media/loc_nope', { name: 'x' })).status).toBe(404)
  })
})
