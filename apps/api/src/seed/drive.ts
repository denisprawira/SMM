import type { MediaKind, ThumbnailTone } from '@smm/shared'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { SeedContext } from './context.js'
import { SEED_WORKSPACE_ID } from './identity.js'
import { daysFromNow, minutesAgo } from './lib/time.js'
import { sandboxTokenColumns } from './lib/tokens.js'

/**
 * Maya's Google Drive index (DESIGN §9.3): the connection, the 11 folders of the web mock `DRIVE_FOLDERS` (counts as
 * the index reported them), the 19 `DRIVE_FILES`, and the 6 logo/photo picker images in Brand assets. Relay never
 * copies these files; rows are references + metadata.
 */

export const SEED_DRIVE_CONNECTION_ID = 'dc_northwind'

type SeedFolder = { id: string; name: string; parentId: string | null; items: number; videos: number; images: number; subfolders: number }

// prettier-ignore
export const SEED_DRIVE_FOLDERS: SeedFolder[] = [
  { id: 'root', name: 'My Drive', parentId: null, items: 1, videos: 585, images: 1621, subfolders: 23 },
  { id: 'northwind', name: 'Northwind', parentId: 'root', items: 3, videos: 585, images: 1621, subfolders: 22 },
  { id: 'content-2025', name: 'Content 2025', parentId: 'northwind', items: 3, videos: 312, images: 972, subfolders: 14 },
  { id: 'november', name: 'November', parentId: 'content-2025', items: 11, videos: 128, images: 402, subfolders: 3 },
  { id: 'reels', name: 'Reels — 9×16', parentId: 'november', items: 24, videos: 24, images: 0, subfolders: 0 },
  { id: 'youtube-long-form', name: 'YouTube long-form', parentId: 'november', items: 8, videos: 8, images: 0, subfolders: 0 },
  { id: 'stills', name: 'Stills', parentId: 'november', items: 61, videos: 0, images: 61, subfolders: 0 },
  { id: 'october', name: 'October', parentId: 'content-2025', items: 142, videos: 104, images: 318, subfolders: 4 },
  { id: 'september', name: 'September', parentId: 'content-2025', items: 96, videos: 80, images: 252, subfolders: 4 },
  { id: 'raw-footage', name: 'Raw footage', parentId: 'northwind', items: 96, videos: 96, images: 0, subfolders: 4 },
  { id: 'brand-assets', name: 'Brand assets', parentId: 'northwind', items: 214, videos: 3, images: 211, subfolders: 2 },
]

type SeedFile = {
  id: string
  name: string
  kind: MediaKind
  tone: ThumbnailTone
  folderId: string
  durationSec?: number
  sizeMb: number
  modified: string
  modifiedBy: string
  width: number
  height: number
  format: 'MP4' | 'MOV' | 'JPG' | 'PNG'
  codecs?: string
  starred?: boolean
}

const LENA = 'Lena Ortiz'
const MAYA = 'Maya Rahman'
const JONAS = 'Jonas Weber'
const H264 = 'H.264 · AAC'

/** `indexOrder` = array index (Drive listing order, the tie-break of every "newest first" list). */
// prettier-ignore
export const SEED_DRIVE_FILES: SeedFile[] = [
  { id: 'f_autumn', name: 'autumn_lookbook_reel_v3.mp4', kind: 'video', tone: 'sunset', folderId: 'november', durationSec: 42, sizeMb: 248, modified: '2025-11-19', modifiedBy: LENA, width: 1080, height: 1920, format: 'MP4', codecs: H264, starred: true },
  { id: 'f_studio', name: 'studio_tour_60s.mov', kind: 'video', tone: 'ocean', folderId: 'november', durationSec: 60, sizeMb: 612, modified: '2025-11-18', modifiedBy: MAYA, width: 1920, height: 1080, format: 'MOV', codecs: H264 },
  { id: 'f_fabric', name: 'fabric-care-tips-03.mp4', kind: 'video', tone: 'sand', folderId: 'reels', durationSec: 28, sizeMb: 96, modified: '2025-11-18', modifiedBy: LENA, width: 1080, height: 1920, format: 'MP4', codecs: H264 },
  { id: 'f_holiday', name: 'holiday_gift_guide_9x16.mp4', kind: 'video', tone: 'berry', folderId: 'november', durationSec: 35, sizeMb: 182, modified: '2025-11-17', modifiedBy: MAYA, width: 1080, height: 1920, format: 'MP4', codecs: H264 },
  { id: 'f_packaging', name: 'packaging_unboxing.mp4', kind: 'video', tone: 'studio', folderId: 'november', durationSec: 51, sizeMb: 204, modified: '2025-11-16', modifiedBy: JONAS, width: 1080, height: 1350, format: 'MP4', codecs: H264 },
  { id: 'f_founders', name: 'founders_qa_full.mp4', kind: 'video', tone: 'slate', folderId: 'youtube-long-form', durationSec: 768, sizeMb: 2100, modified: '2025-11-15', modifiedBy: MAYA, width: 1920, height: 1080, format: 'MP4', codecs: H264, starred: true },
  { id: 'f_night', name: 'night_shoot_bts_01.jpg', kind: 'image', tone: 'night', folderId: 'november', sizeMb: 8.4, modified: '2025-11-15', modifiedBy: JONAS, width: 3024, height: 4032, format: 'JPG' },
  { id: 'f_flatlay', name: 'flatlay_knitwear.jpg', kind: 'image', tone: 'sand', folderId: 'november', sizeMb: 6.1, modified: '2025-11-14', modifiedBy: LENA, width: 3024, height: 4032, format: 'JPG' },
  { id: 'f_lena', name: 'lena_morning_routine.mp4', kind: 'video', tone: 'forest', folderId: 'november', durationSec: 58, sizeMb: 231, modified: '2025-11-14', modifiedBy: LENA, width: 1080, height: 1920, format: 'MP4', codecs: H264 },
  { id: 'f_store', name: 'store_opening_recap.mp4', kind: 'video', tone: 'sunset', folderId: 'october', durationSec: 134, sizeMb: 540, modified: '2025-11-12', modifiedBy: MAYA, width: 1920, height: 1080, format: 'MP4', codecs: H264 },
  { id: 'f_spring', name: 'spring_drop_teaser_cut2.mp4', kind: 'video', tone: 'berry', folderId: 'october', durationSec: 662, sizeMb: 1800, modified: '2025-11-11', modifiedBy: JONAS, width: 1080, height: 1920, format: 'MP4', codecs: H264 },
  { id: 'f_seams', name: 'behind_the_seams_ep4.mp4', kind: 'video', tone: 'night', folderId: 'youtube-long-form', durationSec: 516, sizeMb: 1400, modified: '2025-11-10', modifiedBy: MAYA, width: 1920, height: 1080, format: 'MP4', codecs: H264 },
  { id: 'f_color', name: 'color_story_rust.png', kind: 'image', tone: 'sunset', folderId: 'stills', sizeMb: 4.2, modified: '2025-11-09', modifiedBy: LENA, width: 2048, height: 2048, format: 'PNG' },
  { id: 'f_casting', name: 'model_casting_reel.mp4', kind: 'video', tone: 'ocean', folderId: 'november', durationSec: 84, sizeMb: 318, modified: '2025-11-08', modifiedBy: JONAS, width: 1080, height: 1920, format: 'MP4', codecs: H264 },
  { id: 'f_linen', name: 'linen_collection_still.jpg', kind: 'image', tone: 'studio', folderId: 'stills', sizeMb: 5.7, modified: '2025-11-07', modifiedBy: LENA, width: 4000, height: 5000, format: 'JPG' },
  { id: 'f_raw_lookbook', name: 'A001_C012_lookbook.mov', kind: 'video', tone: 'slate', folderId: 'raw-footage', durationSec: 252, sizeMb: 3400, modified: '2025-10-28', modifiedBy: JONAS, width: 3840, height: 2160, format: 'MOV', codecs: 'ProRes 422 · PCM' },
  { id: 'f_raw_studio', name: 'A002_C004_studio.mov', kind: 'video', tone: 'forest', folderId: 'raw-footage', durationSec: 187, sizeMb: 2600, modified: '2025-10-27', modifiedBy: JONAS, width: 3840, height: 2160, format: 'MOV', codecs: 'ProRes 422 · PCM' },
  { id: 'f_brand_logo', name: 'northwind-logo-lockup.png', kind: 'image', tone: 'studio', folderId: 'brand-assets', sizeMb: 1.2, modified: '2025-09-30', modifiedBy: MAYA, width: 2400, height: 1200, format: 'PNG' },
  { id: 'f_brand_sting', name: 'brand-intro-sting.mp4', kind: 'video', tone: 'night', folderId: 'brand-assets', durationSec: 6, sizeMb: 18, modified: '2025-09-28', modifiedBy: MAYA, width: 1920, height: 1080, format: 'MP4', codecs: H264 },
  // Settings logo / profile-photo picker (names and tones of the settings mock `DRIVE_IMAGES`). Dated before every
  // file above, so the Recent view is unchanged.
  { id: 'drv_logo_night', name: 'northwind-mark-dark.png', kind: 'image', tone: 'night', folderId: 'brand-assets', sizeMb: 0.4, modified: '2025-09-20', modifiedBy: MAYA, width: 2400, height: 2400, format: 'PNG' },
  { id: 'drv_logo_sand', name: 'northwind-mark-sand.png', kind: 'image', tone: 'sand', folderId: 'brand-assets', sizeMb: 0.5, modified: '2025-09-19', modifiedBy: MAYA, width: 2400, height: 2400, format: 'PNG' },
  { id: 'drv_logo_ocean', name: 'northwind-wave.png', kind: 'image', tone: 'ocean', folderId: 'brand-assets', sizeMb: 0.9, modified: '2025-09-18', modifiedBy: MAYA, width: 2400, height: 2400, format: 'PNG' },
  { id: 'drv_portrait_studio', name: 'maya-portrait.jpg', kind: 'image', tone: 'studio', folderId: 'brand-assets', sizeMb: 2.6, modified: '2025-09-17', modifiedBy: MAYA, width: 2400, height: 2400, format: 'JPG' },
  { id: 'drv_team_forest', name: 'team-offsite.jpg', kind: 'image', tone: 'forest', folderId: 'brand-assets', sizeMb: 3, modified: '2025-09-16', modifiedBy: MAYA, width: 2400, height: 2400, format: 'JPG' },
  { id: 'drv_lookbook_berry', name: 'lookbook-cover.jpg', kind: 'image', tone: 'berry', folderId: 'brand-assets', sizeMb: 2.1, modified: '2025-09-15', modifiedBy: MAYA, width: 2400, height: 2400, format: 'JPG' },
]

export const MIME_BY_FORMAT: Record<SeedFile['format'], string> = { MP4: 'video/mp4', MOV: 'video/quicktime', JPG: 'image/jpeg', PNG: 'image/png' }

export async function seedDrive(prisma: PrismaClient, ctx: SeedContext): Promise<void> {
  const id = SEED_DRIVE_CONNECTION_ID
  await prisma.driveConnection.create({
    data: {
      id,
      workspaceId: SEED_WORKSPACE_ID,
      connected: true,
      googleEmail: 'maya@northwind.studio',
      googleSub: 'sbx_google_usr_maya',
      connectedSince: new Date('2025-09-12T16:00:00Z'),
      lastSyncedAt: minutesAgo(ctx.now, 2),
      syncIntervalMinutes: 15,
      contentFolderId: 'content-2025',
      brandFolderId: 'brand-assets',
      storageUsageBytes: 1_244_000_000_000n,
      storageLimitBytes: 2_000_000_000_000n,
      videosBytes: 864_000_000_000n,
      imagesBytes: 118_000_000_000n,
      otherBytes: 262_000_000_000n,
      // Google access tokens live 1 h; the sandbox never refreshes, so keep the fake one valid.
      ...sandboxTokenColumns(ctx.cipher, 'drive_connections', id, daysFromNow(ctx.now, 50)),
      changesPageToken: 'sbx-changes-1',
    },
  })
  await prisma.driveFolder.createMany({
    data: SEED_DRIVE_FOLDERS.map((f, position) => ({
      connectionId: id,
      driveId: f.id,
      name: f.name,
      parentDriveId: f.parentId,
      items: f.items,
      videos: f.videos,
      images: f.images,
      subfolders: f.subfolders,
      position,
    })),
  })
  await prisma.driveFile.createMany({
    data: SEED_DRIVE_FILES.map((f, indexOrder) => ({
      connectionId: id,
      driveId: f.id,
      name: f.name,
      mimeType: MIME_BY_FORMAT[f.format],
      kind: f.kind,
      tone: f.tone,
      parentDriveId: f.folderId,
      durationSec: f.durationSec ?? null,
      sizeBytes: BigInt(Math.round(f.sizeMb * 1e6)),
      modifiedAt: new Date(`${f.modified}T00:00:00.000Z`),
      modifiedByName: f.modifiedBy,
      width: f.width,
      height: f.height,
      format: f.format,
      codecs: f.codecs ?? null,
      starred: f.starred ?? false,
      webViewLink: `https://drive.google.com/file/d/${f.id}/view`,
      indexOrder,
    })),
  })
}
