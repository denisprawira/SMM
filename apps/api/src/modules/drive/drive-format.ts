import { formatLongDateIn, round2, THUMBNAIL_TONES, type MediaKind, type ThumbnailTone } from '@smm/shared'
import { DRIVE_ROOT_ID, folderById, folderChain, folderPath, type DriveFile, type DriveFolder, type DriveState } from '@smm/shared/drive'
import type { DriveConnection as ConnectionRow, DriveFile as FileRow, DriveFolder as FolderRow } from '../../generated/prisma/client.js'

/** Fallback content folder when the stored one disappeared from the index (the seed's "Content 2025"). */
export const DEFAULT_CONTENT_FOLDER_ID = 'content-2025'
export const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly'
/** Full Drive access: lets Relay rename and trash the customer's files and create folders. */
export const DRIVE_FULL_SCOPE = 'https://www.googleapis.com/auth/drive'

/** Whether a granted scope string (space-separated) lets Relay edit the Drive. */
export const canEditDrive = (scope: string) => scope.split(/\s+/).includes(DRIVE_FULL_SCOPE)

/* ── Rows → DTOs ───────────────────────────────────────────────────── */

export const toFolderDto = (f: FolderRow): DriveFolder => ({
  id: f.driveId,
  name: f.name,
  parentId: f.parentDriveId,
  items: f.items,
  counts: { videos: f.videos, images: f.images, subfolders: f.subfolders },
})

/** `modifiedAt` is stored as an instant; the Drive date shown is its UTC date (the seed stores UTC midnights). */
export const toFileDto = (f: FileRow): DriveFile => ({
  id: f.driveId,
  name: f.name,
  kind: f.kind,
  tone: f.tone,
  folderId: f.parentDriveId,
  ...(f.kind === 'video' && f.durationSec != null ? { durationSec: f.durationSec } : {}),
  sizeMb: Number(f.sizeBytes) / 1e6,
  modified: f.modifiedAt.toISOString().slice(0, 10),
  modifiedBy: f.modifiedByName,
  width: f.width,
  height: f.height,
  format: f.format,
  ...(f.codecs ? { codecs: f.codecs } : {}),
  starred: f.starred,
  thumbnailUrl: `/api/drive/files/${encodeURIComponent(f.driveId)}/thumbnail`,
})

/** Folders depth-first from My Drive, siblings by index position; folders whose parent is unknown come last. */
export function depthFirst(rows: FolderRow[]): DriveFolder[] {
  const folders = [...rows].sort((a, b) => a.position - b.position).map(toFolderDto)
  const out: DriveFolder[] = []
  const seen = new Set<string>()
  const visit = (f: DriveFolder) => {
    if (seen.has(f.id)) return
    seen.add(f.id)
    out.push(f)
    for (const c of folders) if (c.parentId === f.id) visit(c)
  }
  for (const f of folders) if (f.parentId === null || !folders.some((p) => p.id === f.parentId)) visit(f)
  for (const f of folders) visit(f)
  return out
}

const EMPTY_COUNTS = { videos: 0, images: 0, subfolders: 0 }

/** The content folder (stored id → seed default → My Drive → a placeholder until the first index finishes). */
export function resolveContentFolder(folders: DriveFolder[], contentFolderId: string): DriveFolder {
  return (
    folderById(folders, contentFolderId) ??
    folderById(folders, DEFAULT_CONTENT_FOLDER_ID) ??
    folderById(folders, DRIVE_ROOT_ID) ?? { id: contentFolderId || DRIVE_ROOT_ID, name: 'My Drive', parentId: null, items: 0, counts: EMPTY_COUNTS }
  )
}

/** "Read-only (drive.readonly)" — the short scope name in brackets. */
export function scopeLabel(scope: string) {
  if (canEditDrive(scope)) return 'Full access (drive)'
  if (scope.split(/\s+/).includes(DRIVE_READONLY_SCOPE)) return 'Read-only (drive.readonly)'
  const short = scope.split(/\s+/).find((s) => s.includes('/auth/drive'))?.split('/auth/')[1]
  return short ? `Limited (${short})` : 'Read-only (drive.readonly)'
}

export const autoSyncLabel = (minutes: number) => `Every ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`

export function storageDto(c: Pick<ConnectionRow, 'storageUsageBytes' | 'storageLimitBytes' | 'videosBytes' | 'imagesBytes' | 'otherBytes'>) {
  return {
    usedTb: round2(Number(c.storageUsageBytes) / 1e12),
    totalTb: Number(c.storageLimitBytes) / 1e12,
    videosGb: Math.round(Number(c.videosBytes) / 1e9),
    imagesGb: Math.round(Number(c.imagesBytes) / 1e9),
    otherGb: Math.round(Number(c.otherBytes) / 1e9),
  }
}

/** `GET /api/drive` (DESIGN §5.3 "Drive"). `conn` null = never connected (always 200, `connected: false`). */
export function buildDriveState(a: { conn: ConnectionRow | null; folders: DriveFolder[]; timeZone: string; scheduledPosts: number }): DriveState {
  const { conn, folders } = a
  if (!conn) {
    const folder = resolveContentFolder([], DRIVE_ROOT_ID)
    return {
      connected: false,
      email: '',
      connectedSince: '',
      lastSyncedAt: 0,
      autoSync: autoSyncLabel(15),
      scope: scopeLabel(DRIVE_READONLY_SCOPE),
      canEdit: false,
      folderId: folder.id,
      storage: { usedTb: 0, totalTb: 0, videosGb: 0, imagesGb: 0, otherGb: 0 },
      scheduledPosts: a.scheduledPosts,
      connectedSinceIso: '',
      folder: { ...folder, path: folder.name },
    }
  }
  const folder = resolveContentFolder(folders, conn.contentFolderId)
  return {
    connected: conn.connected,
    email: conn.googleEmail,
    connectedSince: formatLongDateIn(conn.connectedSince, a.timeZone),
    lastSyncedAt: (conn.lastSyncedAt ?? conn.connectedSince).getTime(),
    autoSync: autoSyncLabel(conn.syncIntervalMinutes),
    scope: scopeLabel(conn.scope),
    canEdit: conn.connected && canEditDrive(conn.scope),
    folderId: folder.id,
    storage: storageDto(conn),
    scheduledPosts: a.scheduledPosts,
    connectedSinceIso: conn.connectedSince.toISOString(),
    folder: { ...folder, path: folderPath(folders, folder.id) || folder.name },
  }
}

/** Breadcrumb root→folder for a listing. */
export const chainOf = (folders: DriveFolder[], id: string) => folderChain(folders, id).map(({ id: cid, name }) => ({ id: cid, name }))

/* ── Drive metadata → index columns (live index) ───────────────────── */

const FORMAT_BY_MIME: Record<string, string> = {
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
  'video/webm': 'WEBM',
  'video/x-msvideo': 'AVI',
  'video/x-matroska': 'MKV',
  'image/jpeg': 'JPG',
  'image/png': 'PNG',
  'image/webp': 'WEBP',
  'image/gif': 'GIF',
  'image/heic': 'HEIC',
}

export const isMediaMime = (mime: string) => mime.startsWith('video/') || mime.startsWith('image/')
export const kindOfMime = (mime: string): MediaKind => (mime.startsWith('video/') ? 'video' : 'image')

/** "MP4" / "MOV" / "JPG" from the mime type, falling back to the file extension. */
export function formatOf(mime: string, name: string) {
  const known = FORMAT_BY_MIME[mime]
  if (known) return known
  const ext = /\.([A-Za-z0-9]{2,5})$/.exec(name)?.[1]
  return (ext ?? mime.split('/')[1] ?? 'FILE').toUpperCase()
}

/** Placeholder thumbnail palette until real thumbnails stream: stable per Drive id. */
export function toneFor(id: string): ThumbnailTone {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return THUMBNAIL_TONES[h % THUMBNAIL_TONES.length]!
}

/** Logo / profile-photo candidates render in square tiles and round avatars: keep near-square images (4:5 … 5:4). */
export const fitsAvatar = (f: { width: number; height: number }) => f.width > 0 && f.height > 0 && f.width / f.height >= 0.8 && f.width / f.height <= 1.25
