import { pipeline } from 'node:stream/promises'
import { Controller, Get, Inject, Logger, Param, Req, Res } from '@nestjs/common'
import { isLocalMediaId } from '@smm/shared/drive'
import type { Request, Response } from 'express'
import { AppError, forbidden, notFound } from '../../common/app-errors.js'
import { Public } from '../../common/public.decorator.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { DRIVE_PROVIDER, type DriveProvider } from '../../providers/provider.types.js'
import { driveProviderError, DriveService } from './drive.service.js'
import { LocalMediaService } from './local-media.service.js'
import { MediaTokenService } from './media-token.js'

/** `bytes=a-b` / `bytes=a-` / `bytes=-n` → inclusive range; null = whole file; 'unsatisfiable' → 416. Multi-ranges are ignored. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'unsatisfiable' {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return null
  if (m[1] === '') {
    const n = Number(m[2])
    if (n === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(m[1])
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  if (start >= size || start > end) return 'unsatisfiable'
  return { start, end }
}

/**
 * `GET /api/media/:token` (#23c, DESIGN §6.6): a signed pass-through of Drive bytes for platforms that pull media.
 * Public, authorised by the HMAC token only (60 min TTL, one workspace + file + target), and only while that target
 * is processing on a live post whose media include the file. Range supported, `Cache-Control: no-store`, never a
 * redirect, nothing persisted.
 */
@Public()
@Controller('media')
export class MediaProxyController {
  private readonly logger = new Logger(MediaProxyController.name)

  constructor(
    private readonly tokens: MediaTokenService,
    private readonly drive: DriveService,
    private readonly localMedia: LocalMediaService,
    private readonly prisma: PrismaService,
    @Inject(DRIVE_PROVIDER) private readonly provider: DriveProvider,
  ) {}

  @Get(':token')
  async stream(@Param('token') token: string, @Req() req: Request, @Res() res: Response) {
    const p = this.tokens.verify(token)
    if (!p) throw forbidden('This media link is invalid or has expired.')
    const target = await this.prisma.publishTarget.findFirst({
      where: { id: p.targetId, workspaceId: p.ws, status: 'processing', post: { deletedAt: null, media: { some: { driveFileId: p.fileId } } } },
      select: { id: true },
    })
    if (!target) throw notFound('This media link is no longer active.')

    let opened: Awaited<ReturnType<DriveProvider['open']>>
    let range: ReturnType<typeof parseRange>
    let size: number
    if (isLocalMediaId(p.fileId)) {
      const meta = await this.localMedia.get(p.ws, p.fileId)
      if (!meta) throw notFound('That uploaded media file is no longer available.')
      size = Number(meta.sizeBytes ?? 0n)
      range = parseRange(req.headers.range, size)
      if (range === 'unsatisfiable') {
        res.status(416).set({ 'Content-Range': `bytes */${size}`, 'Cache-Control': 'no-store' }).end()
        return
      }
      opened = await this.localMedia.open(p.ws, p.fileId, range ?? undefined)
    } else {
      const creds = await this.drive.credsFor(p.ws)
      try {
        const meta = await this.provider.get(creds, p.fileId)
        if (!meta) throw notFound('That file is no longer in Google Drive.')
        size = Number(meta.sizeBytes ?? 0n)
        range = parseRange(req.headers.range, size)
        if (range === 'unsatisfiable') {
          res.status(416).set({ 'Content-Range': `bytes */${size}`, 'Cache-Control': 'no-store' }).end()
          return
        }
        opened = await this.provider.open(creds, p.fileId, range ?? undefined)
      } catch (e) {
        throw e instanceof AppError ? e : driveProviderError(e)
      }
    }

    const length = range ? range.end - range.start + 1 : size
    res.status(range ? 206 : 200).set({
      'Content-Type': opened.mimeType,
      'Content-Length': String(length),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${size}` } : {}),
    })
    if (req.method === 'HEAD') {
      opened.stream.destroy()
      res.end()
      return
    }
    try {
      await pipeline(opened.stream, res)
    } catch (e) {
      this.logger.warn(`Media proxy stream for target ${p.targetId} ended early: ${(e as Error).message}`)
    }
  }
}
