import { randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Injectable } from '@nestjs/common'
import { LOCAL_MEDIA_FOLDER_ID, LOCAL_MEDIA_PREFIX, type DriveFile } from '@smm/shared/drive'
import { AppError, badRequest, notFound } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import type { LocalMedia as LocalMediaRow } from '../../generated/prisma/client.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import type { DriveItem } from '../../providers/provider.types.js'
import { formatOf, isMediaMime, kindOfMime, toneFor } from './drive-format.js'

const MAX_MEDIA_BYTES = 500 * 1024 * 1024 // 500 MB
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024 // 5 MB

const EXT_BY_MIME: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-m4v': '.m4v',
  'video/x-msvideo': '.avi',
  'video/x-matroska': '.mkv',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
}

function safeBaseName(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // Keep raw string if malformed percent-encoding.
  }
  const base = path.basename(decoded).replace(/[\r\n\0]/g, '').trim()
  return (base || fallback).slice(0, 255)
}

function safeExt(mimeType: string, fileName: string): string {
  const fromMime = EXT_BY_MIME[mimeType]
  if (fromMime) return fromMime
  const ext = path.extname(fileName).toLowerCase()
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : ''
}

function parseOptionalInt(raw: string | undefined, min: number, max: number): number | undefined {
  if (!raw) return undefined
  const n = Number(raw)
  if (!Number.isFinite(n)) return undefined
  const rounded = Math.round(n)
  return rounded >= min && rounded <= max ? rounded : undefined
}

export type LocalMediaUploadMeta = {
  fileName?: string
  mimeType: string
  width?: string
  height?: string
  durationSec?: string
}

/**
 * Direct-from-device media storage (`loc_*`). Files live on disk under `LOCAL_UPLOADS_DIR` (default `./uploads`),
 * indexed in `local_media`, and stream through the same publish + media-proxy pipeline as Google Drive files.
 */
@Injectable()
export class LocalMediaService {
  readonly rootDir: string

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {
    this.rootDir = path.resolve(process.cwd(), process.env.LOCAL_UPLOADS_DIR ?? 'uploads')
  }

  async list(ctx: Pick<RequestContext, 'workspaceId'>): Promise<DriveFile[]> {
    const rows = await this.prisma.localMedia.findMany({
      where: { workspaceId: ctx.workspaceId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    return rows.map((r) => this.toDto(r))
  }

  async findManyByIds(workspaceId: string, ids: readonly string[]): Promise<LocalMediaRow[]> {
    if (ids.length === 0) return []
    return this.prisma.localMedia.findMany({ where: { workspaceId, id: { in: [...ids] } } })
  }

  async upload(ctx: Pick<RequestContext, 'workspaceId' | 'userId'>, stream: Readable, meta: LocalMediaUploadMeta): Promise<DriveFile> {
    const mimeType = meta.mimeType.split(';', 1)[0]!.trim().toLowerCase()
    if (!isMediaMime(mimeType)) throw badRequest('Upload a supported video or image file (MP4, MOV, WebM, JPG, PNG, WebP, GIF).')

    const id = `${LOCAL_MEDIA_PREFIX}${randomBytes(8).toString('hex')}`
    const name = safeBaseName(meta.fileName, `upload${safeExt(mimeType, '')}`)
    const kind = kindOfMime(mimeType)
    const storageKey = this.relativeKey(ctx.workspaceId, `${id}${safeExt(mimeType, name)}`)
    const absPath = this.resolveKey(storageKey)

    const bytes = await this.writeStreamToDisk(stream, absPath, MAX_MEDIA_BYTES)
    if (bytes === 0) {
      await rm(absPath, { force: true })
      throw badRequest('Uploaded file is empty.')
    }

    const width = parseOptionalInt(meta.width, 1, 16_384) ?? (kind === 'video' ? 1080 : 1080)
    const height = parseOptionalInt(meta.height, 1, 16_384) ?? (kind === 'video' ? 1920 : 1080)
    const durationSec = kind === 'video' ? (parseOptionalInt(meta.durationSec, 0, 86_400) ?? 1) : null
    const now = this.clock.now()

    try {
      const row = await this.prisma.localMedia.create({
        data: {
          id,
          workspaceId: ctx.workspaceId,
          uploadedById: ctx.userId,
          name,
          mimeType,
          kind,
          tone: toneFor(id),
          durationSec,
          sizeBytes: BigInt(bytes),
          width,
          height,
          format: formatOf(mimeType, name),
          storageKey,
          createdAt: now,
        },
      })
      return this.toDto(row)
    } catch (e) {
      await rm(absPath, { force: true })
      throw e
    }
  }

  async saveThumbnail(ctx: Pick<RequestContext, 'workspaceId'>, id: string, stream: Readable, rawMime: string): Promise<DriveFile> {
    const row = await this.requireRow(ctx.workspaceId, id)
    const mimeType = rawMime.split(';', 1)[0]!.trim().toLowerCase()
    if (!mimeType.startsWith('image/')) throw badRequest('Thumbnail must be an image.')

    const thumbnailKey = this.relativeKey(ctx.workspaceId, `${id}.thumb${safeExt(mimeType, 'thumb.jpg')}`)
    const absPath = this.resolveKey(thumbnailKey)
    const bytes = await this.writeStreamToDisk(stream, absPath, MAX_THUMBNAIL_BYTES)
    if (bytes === 0) {
      await rm(absPath, { force: true })
      throw badRequest('Thumbnail image is empty.')
    }

    const updated = await this.prisma.localMedia.update({ where: { id: row.id }, data: { thumbnailKey } })
    return this.toDto(updated)
  }

  async openThumbnail(ctx: Pick<RequestContext, 'workspaceId'>, id: string): Promise<{ stream: Readable; mimeType: string }> {
    const row = await this.requireRow(ctx.workspaceId, id)
    const key = row.thumbnailKey ?? (row.kind === 'image' ? row.storageKey : null)
    if (!key) throw notFound('This uploaded video has no thumbnail.')
    const absPath = this.resolveKey(key)
    await stat(absPath).catch(() => {
      throw notFound('Thumbnail file is no longer on disk.')
    })
    const mimeType = row.thumbnailKey ? (row.thumbnailKey.endsWith('.png') ? 'image/png' : row.thumbnailKey.endsWith('.webp') ? 'image/webp' : 'image/jpeg') : row.mimeType
    return { stream: createReadStream(absPath), mimeType }
  }

  /** `PATCH /api/local-media/:id` — the name shown in Relay (the file on disk keeps its storage key). */
  async rename(ctx: Pick<RequestContext, 'workspaceId'>, id: string, name: string): Promise<DriveFile> {
    const row = await this.requireRow(ctx.workspaceId, id)
    return this.toDto(await this.prisma.localMedia.update({ where: { id: row.id }, data: { name } }))
  }

  async remove(ctx: Pick<RequestContext, 'workspaceId'>, id: string): Promise<void> {
    const row = await this.requireRow(ctx.workspaceId, id)
    await this.prisma.localMedia.delete({ where: { id: row.id } })
    await rm(this.resolveKey(row.storageKey), { force: true })
    if (row.thumbnailKey) await rm(this.resolveKey(row.thumbnailKey), { force: true })
  }

  /** Metadata compatible with `DriveProvider.get()` for media proxy + publish pipeline. */
  async get(workspaceId: string, id: string): Promise<DriveItem | null> {
    const row = await this.prisma.localMedia.findFirst({ where: { id, workspaceId } })
    if (!row) return null
    try {
      await stat(this.resolveKey(row.storageKey))
    } catch {
      return null
    }
    return {
      id: row.id,
      name: row.name,
      mimeType: row.mimeType,
      parents: [LOCAL_MEDIA_FOLDER_ID],
      sizeBytes: row.sizeBytes,
      modifiedAt: row.createdAt,
      modifiedByName: '',
      starred: false,
      sharedWithMe: false,
      width: row.width,
      height: row.height,
      ...(row.durationSec != null ? { durationSec: row.durationSec } : {}),
      trashed: false,
    }
  }

  /** Byte stream with optional inclusive Range, compatible with `DriveProvider.open()`. */
  async open(workspaceId: string, id: string, range?: { start: number; end?: number }): Promise<{ stream: Readable; sizeBytes: number; mimeType: string }> {
    const row = await this.requireRow(workspaceId, id)
    const absPath = this.resolveKey(row.storageKey)
    const info = await stat(absPath).catch(() => {
      throw notFound('That uploaded media file is no longer available.')
    })
    const stream = createReadStream(absPath, range ? { start: range.start, end: range.end } : undefined)
    return { stream, sizeBytes: info.size, mimeType: row.mimeType }
  }

  toDto(row: LocalMediaRow): DriveFile {
    const hasThumb = Boolean(row.thumbnailKey) || row.kind === 'image'
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      tone: row.tone,
      folderId: LOCAL_MEDIA_FOLDER_ID,
      ...(row.kind === 'video' && row.durationSec != null ? { durationSec: row.durationSec } : {}),
      sizeMb: Number(row.sizeBytes) / 1e6,
      modified: row.createdAt.toISOString().slice(0, 10),
      modifiedBy: 'Uploaded',
      width: row.width,
      height: row.height,
      format: row.format,
      ...(hasThumb ? { thumbnailUrl: `/api/local-media/${encodeURIComponent(row.id)}/thumbnail` } : {}),
      source: 'local',
    }
  }

  private async requireRow(workspaceId: string, id: string): Promise<LocalMediaRow> {
    const row = await this.prisma.localMedia.findFirst({ where: { id, workspaceId } })
    if (!row) throw notFound(`No uploaded media with id “${id}”.`)
    return row
  }

  private relativeKey(workspaceId: string, fileName: string): string {
    const safeWs = workspaceId.replace(/[^A-Za-z0-9_-]/g, '_')
    return path.posix.join(safeWs, path.posix.basename(fileName))
  }

  private resolveKey(storageKey: string): string {
    const abs = path.resolve(this.rootDir, storageKey)
    if (abs !== this.rootDir && !abs.startsWith(this.rootDir + path.sep)) {
      throw badRequest('Invalid storage path.')
    }
    return abs
  }

  private async writeStreamToDisk(stream: Readable, absPath: string, maxBytes: number): Promise<number> {
    await mkdir(path.dirname(absPath), { recursive: true })
    let total = 0
    const out = createWriteStream(absPath, { flags: 'wx' })
    stream.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        stream.destroy(new AppError(413, 'PAYLOAD_TOO_LARGE', `File exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`))
      }
    })
    try {
      await pipeline(stream, out)
      return total
    } catch (e) {
      await rm(absPath, { force: true }).catch(() => undefined)
      throw e
    }
  }
}
