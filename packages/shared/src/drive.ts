import { z } from 'zod'
import { IdSchema, MediaKindSchema, ThumbnailToneSchema } from './primitives.ts'

/**
 * Drive contracts (DESIGN §5.2 #14–#23). Relay never copies media: it keeps an index of Drive *references* (ids +
 * metadata) and streams bytes from Drive at publish time. Folder and file ids are the Drive ids.
 */

/** "My Drive". The index stores the Drive root under this alias. */
export const DRIVE_ROOT_ID = 'root'

/** Folder & id conventions for workspace-local uploaded media (not stored in Drive). */
export const LOCAL_MEDIA_FOLDER_ID = 'local'
export const LOCAL_MEDIA_PREFIX = 'loc_'
export const isLocalMediaId = (id: string) => id.startsWith(LOCAL_MEDIA_PREFIX)

/** Virtual views in the Drive browser's left column (Users / Clock / Sun icons). */
export const DRIVE_VIEWS = ['shared', 'recent', 'starred'] as const
export type DriveView = (typeof DRIVE_VIEWS)[number]
export const isDriveView = (id: string): id is DriveView => (DRIVE_VIEWS as readonly string[]).includes(id)
export const DRIVE_VIEW_TITLE: Record<DriveView, string> = { shared: 'Shared with me', recent: 'Recent', starred: 'Starred' }

/** Recent view = the newest N media of the connection. */
export const DRIVE_RECENT_LIMIT = 8

/* ── Index rows ────────────────────────────────────────────────────── */

export const DriveFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  /** Item count shown on folder cards in the Drive browser (direct children, as reported by the index). */
  items: z.number(),
  /** Totals for the whole subtree, as reported by the Drive index. */
  counts: z.object({ videos: z.number(), images: z.number(), subfolders: z.number() }),
})
export type DriveFolder = z.infer<typeof DriveFolderSchema>

export const DriveFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: MediaKindSchema,
  tone: ThumbnailToneSchema,
  folderId: z.string(),
  /** Seconds; videos only. */
  durationSec: z.number().optional(),
  /** Decimal megabytes (Drive reports decimal units). */
  sizeMb: z.number(),
  /** ISO date (YYYY-MM-DD) of the Drive modified time. */
  modified: z.string(),
  modifiedBy: z.string(),
  width: z.number(),
  height: z.number(),
  /** Container, e.g. "MP4", "MOV", "JPG". */
  format: z.string(),
  /** Codecs for videos, e.g. "H.264 · AAC" (Drive does not report codecs for live files). */
  codecs: z.string().optional(),
  starred: z.boolean().optional(),
  /** Same-origin authenticated thumbnail proxy; present when Drive provides a thumbnail or local upload has one. */
  thumbnailUrl: z.string().optional(),
  /** Where the file is stored (`drive` by default; `local` for direct device uploads). */
  source: z.enum(['drive', 'local']).optional(),
})
export type DriveFile = z.infer<typeof DriveFileSchema>

/** Logo / profile-photo picker entry (Settings). */
export const DriveImageSchema = z.object({ id: z.string(), name: z.string(), tone: ThumbnailToneSchema })
export type DriveImage = z.infer<typeof DriveImageSchema>

/* ── #14 GET /api/drive ────────────────────────────────────────────── */

export const DriveStorageSchema = z.object({ usedTb: z.number(), totalTb: z.number(), videosGb: z.number(), imagesGb: z.number(), otherGb: z.number() })

export const DriveConnectionSchema = z.object({
  connected: z.boolean(),
  email: z.string(),
  /** "Sep 12, 2025" (workspace time zone). */
  connectedSince: z.string(),
  /** Epoch ms of the last successful index sync. */
  lastSyncedAt: z.number(),
  /** "Every 15 minutes" */
  autoSync: z.string(),
  /** "Read-only (drive.readonly)" | "Full access (drive)" */
  scope: z.string(),
  /** Relay may rename and trash files and create folders in this Drive (the connection has the full `drive` scope). */
  canEdit: z.boolean(),
  /** Content folder — the Library lists media inside it and its subfolders. */
  folderId: z.string(),
  storage: DriveStorageSchema,
  /** Upcoming posts whose media live in this Drive (paused on disconnect). */
  scheduledPosts: z.number(),
  /** + ISO instant of the first connect ('' when never connected). */
  connectedSinceIso: z.string(),
})
export type DriveConnection = z.infer<typeof DriveConnectionSchema>

export const DriveStateSchema = DriveConnectionSchema.extend({ folder: DriveFolderSchema.extend({ path: z.string() }) })
export type DriveState = z.infer<typeof DriveStateSchema>

/* ── #15–#18 ───────────────────────────────────────────────────────── */

export const DriveFoldersSchema = z.array(DriveFolderSchema)

export const DriveListingSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Breadcrumb from My Drive; one entry for virtual views. */
  chain: z.array(z.object({ id: z.string(), name: z.string() })),
  folders: z.array(DriveFolderSchema),
  files: z.array(DriveFileSchema),
})
export type DriveListing = z.infer<typeof DriveListingSchema>

/** `?ids=a,b` (comma-separated, ≤ 200). */
export const DRIVE_FILES_MAX_IDS = 200
export const DriveFilesQuerySchema = z.object({
  ids: z.preprocess(
    (v) => (v === undefined ? [] : (Array.isArray(v) ? v : [v]).flatMap((x) => String(x).split(',')).filter(Boolean)),
    z.array(IdSchema).max(DRIVE_FILES_MAX_IDS, `At most ${DRIVE_FILES_MAX_IDS} ids`),
  ),
})
export type DriveFilesQuery = z.infer<typeof DriveFilesQuerySchema>
export const DriveFilesSchema = z.array(DriveFileSchema)

export const DriveImagesSchema = z.object({ path: z.string(), images: z.array(DriveImageSchema) })
export type DriveImages = z.infer<typeof DriveImagesSchema>

/* ── #19–#23 mutations ─────────────────────────────────────────────── */

export const DriveConnectBodySchema = z.object({ popup: z.boolean().optional() }).default({})
export type DriveConnectBody = z.infer<typeof DriveConnectBodySchema>

/** Sandbox completes at once (`authorizeUrl` null, `state` set); live returns the Google consent URL to open. */
export const DriveConnectResultSchema = z.object({ authorizeUrl: z.string().nullable(), state: DriveStateSchema.nullable() })
export type DriveConnectResult = z.infer<typeof DriveConnectResultSchema>

export const DriveSyncResultSchema = DriveStateSchema.extend({ changes: z.number() })
export type DriveSyncResult = z.infer<typeof DriveSyncResultSchema>

export const ChangeDriveFolderBodySchema = z.object({ folderId: IdSchema })
export type ChangeDriveFolderBody = z.infer<typeof ChangeDriveFolderBodySchema>

/* ── Editing (needs the full `drive` scope; device uploads need none) ── */

/** A file or folder name: trimmed, 1–255 characters (Google Drive's own limit is far higher). */
export const MediaNameSchema = z.string().trim().min(1, 'Enter a name').max(255, 'At most 255 characters')

/** `PATCH /api/drive/files/:id`, `PATCH /api/drive/folders/:id`, `PATCH /api/local-media/:id` */
export const RenameMediaBodySchema = z.object({ name: MediaNameSchema })
export type RenameMediaBody = z.infer<typeof RenameMediaBodySchema>

/** `POST /api/drive/folders` — a new folder inside `parentId` (`root` = My Drive). */
export const CreateDriveFolderBodySchema = z.object({ parentId: IdSchema, name: MediaNameSchema })
export type CreateDriveFolderBody = z.infer<typeof CreateDriveFolderBodySchema>

/** `postMessage` type the OAuth popup sends to its opener when the Drive connect finishes. */
export const DRIVE_CONNECTED_MESSAGE = 'relay:drive-connected'

/* ── Folder tree helpers (pure; shared by the api and the web) ─────── */

type TreeFolder = Pick<DriveFolder, 'id' | 'name' | 'parentId'>

export const folderById = <F extends TreeFolder>(folders: readonly F[], id: string) => folders.find((f) => f.id === id)

/** Root → folder chain, e.g. [My Drive, Northwind, Content 2025]. */
export function folderChain<F extends TreeFolder>(folders: readonly F[], id: string): F[] {
  const chain: F[] = []
  const seen = new Set<string>()
  let current = folderById(folders, id)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    chain.unshift(current)
    current = current.parentId ? folderById(folders, current.parentId) : undefined
  }
  return chain
}

/** "My Drive / Northwind / Content 2025" */
export const folderPath = (folders: readonly TreeFolder[], id: string) =>
  folderChain(folders, id)
    .map((f) => f.name)
    .join(' / ')

/** The folder and every folder below it. */
export function subtreeIds(folders: readonly TreeFolder[], id: string): Set<string> {
  const ids = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders) {
      if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
        ids.add(f.id)
        grew = true
      }
    }
  }
  return ids
}

/** Direct children in index order. */
export const childFolders = <F extends TreeFolder>(folders: readonly F[], id: string) => folders.filter((f) => f.parentId === id)
