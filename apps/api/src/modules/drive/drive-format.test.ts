import { describe, expect, it } from 'vitest'
import type { DriveConnection, DriveFile, DriveFolder } from '../../generated/prisma/client.js'
import { SEED_DRIVE_FILES, SEED_DRIVE_FOLDERS, MIME_BY_FORMAT } from '../../seed/drive.js'
import { zeroStream } from '../../providers/sandbox/drive.sandbox.js'
import { buildDriveState, depthFirst, fitsAvatar, formatOf, resolveContentFolder, scopeLabel, storageDto, toFileDto, toneFor } from './drive-format.js'

const folderRows: DriveFolder[] = SEED_DRIVE_FOLDERS.map((f, position) => ({
  pk: `pk_${f.id}`,
  connectionId: 'dc',
  driveId: f.id,
  name: f.name,
  parentDriveId: f.parentId,
  items: f.items,
  videos: f.videos,
  images: f.images,
  subfolders: f.subfolders,
  position,
}))

const fileRow = (id: string): DriveFile => {
  const i = SEED_DRIVE_FILES.findIndex((f) => f.id === id)
  const f = SEED_DRIVE_FILES[i]!
  return {
    pk: `pk_${id}`,
    connectionId: 'dc',
    driveId: f.id,
    name: f.name,
    mimeType: MIME_BY_FORMAT[f.format],
    kind: f.kind,
    tone: f.tone,
    parentDriveId: f.folderId,
    durationSec: f.durationSec ?? null,
    sizeBytes: BigInt(Math.round(f.sizeMb * 1e6)),
    modifiedAt: new Date(`${f.modified}T00:00:00Z`),
    modifiedByName: f.modifiedBy,
    width: f.width,
    height: f.height,
    format: f.format,
    codecs: f.codecs ?? null,
    starred: f.starred ?? false,
    sharedWithMe: false,
    thumbnailLink: null,
    webViewLink: null,
    trashed: false,
    indexOrder: i,
  }
}

const conn: DriveConnection = {
  id: 'dc',
  workspaceId: 'ws_northwind',
  connected: true,
  googleEmail: 'maya@northwind.studio',
  googleSub: 'sub',
  scope: 'https://www.googleapis.com/auth/drive.readonly',
  connectedSince: new Date('2025-09-12T16:00:00Z'),
  disconnectedAt: null,
  lastSyncedAt: new Date('2025-11-21T15:38:00Z'),
  syncIntervalMinutes: 15,
  contentFolderId: 'content-2025',
  storageUsageBytes: 1_244_000_000_000n,
  storageLimitBytes: 2_000_000_000_000n,
  videosBytes: 864_000_000_000n,
  imagesBytes: 118_000_000_000n,
  otherBytes: 262_000_000_000n,
  brandFolderId: 'brand-assets',
  accessTokenEnc: null,
  refreshTokenEnc: null,
  tokenExpiresAt: null,
  changesPageToken: null,
}

describe('Drive DTOs', () => {
  it('files keep the mock shape (sizes in decimal MB, UTC date, no duration on images)', () => {
    expect(toFileDto(fileRow('f_autumn'))).toEqual({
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
    const night = toFileDto(fileRow('f_night'))
    expect(night.sizeMb).toBe(8.4)
    expect(night).not.toHaveProperty('durationSec')
    expect(night).not.toHaveProperty('codecs')
    expect(toFileDto(fileRow('f_flatlay')).sizeMb).toBe(6.1)
  })

  it('folders come depth-first by position', () => {
    expect(depthFirst([...folderRows].reverse()).map((f) => f.id)).toEqual(SEED_DRIVE_FOLDERS.map((f) => f.id))
  })

  it('builds the Drive page state (seed figures)', () => {
    const folders = depthFirst(folderRows)
    const s = buildDriveState({ conn, folders, timeZone: 'America/New_York', scheduledPosts: 12 })
    expect(s).toMatchObject({
      connected: true,
      email: 'maya@northwind.studio',
      connectedSince: 'Sep 12, 2025',
      lastSyncedAt: Date.parse('2025-11-21T15:38:00Z'),
      autoSync: 'Every 15 minutes',
      scope: 'Read-only (drive.readonly)',
      folderId: 'content-2025',
      storage: { usedTb: 1.24, totalTb: 2, videosGb: 864, imagesGb: 118, otherGb: 262 },
      scheduledPosts: 12,
      folder: { id: 'content-2025', name: 'Content 2025', path: 'My Drive / Northwind / Content 2025', counts: { videos: 312, images: 972, subfolders: 14 } },
    })
    expect(s.folder.counts.videos + s.folder.counts.images).toBe(1284)
  })

  it('never-connected state is a disconnected placeholder', () => {
    const s = buildDriveState({ conn: null, folders: [], timeZone: 'UTC', scheduledPosts: 0 })
    expect(s).toMatchObject({ connected: false, email: '', lastSyncedAt: 0, folderId: 'root', folder: { name: 'My Drive', path: 'My Drive' } })
  })

  it('content folder falls back when the stored one left the index', () => {
    const folders = depthFirst(folderRows)
    expect(resolveContentFolder(folders, 'gone').id).toBe('content-2025')
    expect(resolveContentFolder(folders.filter((f) => f.id !== 'content-2025'), 'gone').id).toBe('root')
    expect(resolveContentFolder([], 'x')).toMatchObject({ id: 'x', name: 'My Drive' })
  })

  it('labels and storage helpers', () => {
    expect(scopeLabel('openid https://www.googleapis.com/auth/drive.readonly email')).toBe('Read-only (drive.readonly)')
    expect(scopeLabel('https://www.googleapis.com/auth/drive.file')).toBe('Limited (drive.file)')
    expect(storageDto({ ...conn, storageUsageBytes: 1_235_000_000_000n })).toMatchObject({ usedTb: 1.24 })
    expect(formatOf('video/quicktime', 'a.mov')).toBe('MOV')
    expect(formatOf('application/octet-stream', 'clip.mkv')).toBe('MKV')
    expect(toneFor('f_x')).toBe(toneFor('f_x'))
  })

  it('picker candidates are near-square images', () => {
    expect(fitsAvatar(fileRow('drv_logo_night'))).toBe(true)
    expect(fitsAvatar(fileRow('f_brand_logo'))).toBe(false) // 2400×1200 lockup
    expect(SEED_DRIVE_FILES.filter((f) => f.folderId === 'brand-assets' && f.kind === 'image' && fitsAvatar(f)).map((f) => f.id)).toEqual([
      'drv_logo_night',
      'drv_logo_sand',
      'drv_logo_ocean',
      'drv_portrait_studio',
      'drv_team_forest',
      'drv_lookbook_berry',
    ])
  })
})

describe('sandbox zero stream', () => {
  it('produces exactly n bytes lazily', async () => {
    let total = 0
    let chunks = 0
    for await (const c of zeroStream(200_000)) {
      total += (c as Buffer).length
      chunks++
    }
    expect(total).toBe(200_000)
    expect(chunks).toBe(4)
  })
})
