import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { subtreeIds } from '@smm/shared/drive'
import type { DriveConnection, DriveFile, DriveFolder } from '../../generated/prisma/client.js'
import { ProviderError } from '../provider-errors.js'
import type { DriveCreds, DriveItem, DriveProvider, ProviderDeps } from '../provider.types.js'

export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder'
const SANDBOX_PAGE_TOKEN = 'sbx-changes-1'
const MIME_BY_FORMAT: Record<string, string> = { MP4: 'video/mp4', MOV: 'video/quicktime', JPG: 'image/jpeg', JPEG: 'image/jpeg', PNG: 'image/png', WEBP: 'image/webp' }

/** One shared 64 KiB block of zeros: synthetic streams push it repeatedly, so a 2 GB file never allocates 2 GB. */
const ZERO = Buffer.alloc(64 * 1024)

/** `length` zero bytes, produced lazily as the consumer reads. */
export function zeroStream(length: number): Readable {
  let left = Math.max(0, length)
  return new Readable({
    read() {
      if (left <= 0) {
        this.push(null)
        return
      }
      const n = Math.min(left, ZERO.length)
      left -= n
      this.push(n === ZERO.length ? ZERO : ZERO.subarray(0, n))
    },
  })
}

const fileItem = (f: DriveFile): DriveItem => ({
  id: f.driveId,
  name: f.name,
  mimeType: f.mimeType,
  parents: [f.parentDriveId],
  sizeBytes: f.sizeBytes,
  modifiedAt: f.modifiedAt,
  modifiedByName: f.modifiedByName,
  starred: f.starred,
  sharedWithMe: f.sharedWithMe,
  width: f.width,
  height: f.height,
  ...(f.durationSec != null ? { durationSec: f.durationSec } : {}),
  ...(f.thumbnailLink ? { thumbnailLink: f.thumbnailLink } : {}),
  ...(f.webViewLink ? { webViewLink: f.webViewLink } : {}),
  trashed: f.trashed,
})

const folderItem = (f: DriveFolder): DriveItem => ({
  id: f.driveId,
  name: f.name,
  mimeType: DRIVE_FOLDER_MIME,
  parents: f.parentDriveId ? [f.parentDriveId] : [],
  modifiedAt: new Date(0),
  modifiedByName: '',
  starred: false,
  sharedWithMe: false,
  trashed: false,
})

/**
 * Sandbox Drive (DESIGN §6.3): serves the seeded index, never changes on its own (sync reports 0 changes; edits made in
 * Relay go straight to the index), and streams synthetic
 * zero bytes for `open()` honouring `range`. Ids starting `gen_` are the generated seed posts' files, which live
 * outside the content folder: `get()` and `open()` resolve them from the post's media snapshot (REVIEW W3-3), so the
 * publish preflight and the stream agree. Unknown ids → `ERR_FILE_MISSING`; a disconnected Drive → reauth.
 */
export class SandboxDriveProvider implements DriveProvider {
  constructor(protected readonly deps: ProviderDeps) {}

  private async connection(c: DriveCreds): Promise<DriveConnection> {
    const conn = await this.deps.prisma.driveConnection.findUnique({ where: { id: c.connectionId } })
    if (!conn || conn.workspaceId !== c.workspaceId || !conn.connected) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 409, 'Google Drive is not connected')
    return conn
  }

  async about(c: DriveCreds) {
    const conn = await this.connection(c)
    return { email: conn.googleEmail, sub: conn.googleSub ?? `sbx_google_${conn.workspaceId}`, usageBytes: conn.storageUsageBytes, limitBytes: conn.storageLimitBytes }
  }

  async *walk(c: DriveCreds, rootFolderId: string): AsyncIterable<DriveItem> {
    const conn = await this.connection(c)
    const folders = await this.deps.prisma.driveFolder.findMany({ where: { connectionId: conn.id }, orderBy: { position: 'asc' } })
    const ids = subtreeIds(
      folders.map((f) => ({ id: f.driveId, name: f.name, parentId: f.parentDriveId })),
      rootFolderId,
    )
    for (const f of folders) if (f.driveId !== rootFolderId && ids.has(f.driveId)) yield folderItem(f)
    const files = await this.deps.prisma.driveFile.findMany({ where: { connectionId: conn.id, trashed: false, parentDriveId: { in: [...ids] } }, orderBy: { indexOrder: 'asc' } })
    for (const f of files) yield fileItem(f)
  }

  async changes(c: DriveCreds, pageToken: string) {
    await this.connection(c)
    return { items: [], removed: [], nextPageToken: pageToken }
  }

  async startPageToken(c: DriveCreds) {
    await this.connection(c)
    return SANDBOX_PAGE_TOKEN
  }

  async get(c: DriveCreds, fileId: string): Promise<DriveItem | null> {
    const conn = await this.connection(c)
    const row = await this.deps.prisma.driveFile.findUnique({ where: { connectionId_driveId: { connectionId: conn.id, driveId: fileId } } })
    if (row) return row.trashed ? null : fileItem(row)
    const folder = await this.deps.prisma.driveFolder.findUnique({ where: { connectionId_driveId: { connectionId: conn.id, driveId: fileId } } })
    if (folder) return folderItem(folder)
    if (!fileId.startsWith('gen_')) return null
    // Generated seed posts reference files outside the content folder: describe them from the media snapshot.
    const media = await this.deps.prisma.postMedia.findFirst({ where: { driveFileId: fileId, post: { workspaceId: c.workspaceId } } })
    if (!media) return null
    return {
      id: fileId,
      name: media.name,
      mimeType: MIME_BY_FORMAT[media.format.toUpperCase()] ?? (media.kind === 'video' ? 'video/mp4' : 'image/jpeg'),
      parents: [],
      sizeBytes: BigInt(Math.round(media.sizeMb * 1e6)),
      modifiedAt: new Date(0),
      modifiedByName: '',
      starred: false,
      sharedWithMe: false,
      ...(media.width != null ? { width: media.width } : {}),
      ...(media.height != null ? { height: media.height } : {}),
      ...(media.durationSec != null ? { durationSec: media.durationSec } : {}),
      trashed: false,
    }
  }

  async rename(c: DriveCreds, fileId: string, name: string): Promise<DriveItem> {
    const item = await this.get(c, fileId)
    if (!item) throw new ProviderError('ERR_FILE_MISSING', false, { file: fileId }, 404, `Drive file ${fileId} not found`)
    return { ...item, name, ...(item.mimeType === DRIVE_FOLDER_MIME ? {} : { modifiedAt: this.deps.clock.now() }) }
  }

  async trash(c: DriveCreds, fileId: string): Promise<void> {
    if (!(await this.get(c, fileId))) throw new ProviderError('ERR_FILE_MISSING', false, { file: fileId }, 404, `Drive file ${fileId} not found`)
  }

  async createFolder(c: DriveCreds, parentId: string, name: string): Promise<DriveItem> {
    await this.connection(c)
    return { id: `sbx_folder_${randomBytes(6).toString('hex')}`, name, mimeType: DRIVE_FOLDER_MIME, parents: [parentId], modifiedAt: this.deps.clock.now(), modifiedByName: '', starred: false, sharedWithMe: false, trashed: false }
  }

  async open(c: DriveCreds, fileId: string, range?: { start: number; end?: number }) {
    const item = await this.get(c, fileId)
    if (!item || item.mimeType === DRIVE_FOLDER_MIME) throw new ProviderError('ERR_FILE_MISSING', false, { file: fileId }, 404, `Drive file ${fileId} not found`)
    const sizeBytes = Number(item.sizeBytes ?? 0n)
    const start = Math.min(Math.max(0, range?.start ?? 0), sizeBytes)
    const end = Math.min(range?.end ?? sizeBytes - 1, sizeBytes - 1)
    return { stream: zeroStream(end - start + 1), sizeBytes, mimeType: item.mimeType }
  }
}
