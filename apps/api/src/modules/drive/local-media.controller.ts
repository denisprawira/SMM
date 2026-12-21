import { pipeline } from 'node:stream/promises'
import { Controller, Delete, Get, HttpCode, Patch, Post, Req, Res } from '@nestjs/common'
import { DriveFileSchema, DriveFilesSchema, RenameMediaBodySchema, type DriveFile, type RenameMediaBody } from '@smm/shared/drive'
import type { Request, Response } from 'express'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { IdParam, ZBody } from '../../common/zod.decorators.js'
import { LocalMediaService } from './local-media.service.js'

const header = (req: Request, name: string): string | undefined => {
  const v = req.headers[name]
  return Array.isArray(v) ? v[0] : v
}

/** Direct local media uploads (`/api/local-media`). Stored on disk per workspace and streamed like Drive media. */
@Controller('local-media')
export class LocalMediaController {
  constructor(private readonly local: LocalMediaService) {}

  @Get()
  @ResponseSchema(DriveFilesSchema)
  list(@Ctx() ctx: RequestContext): Promise<DriveFile[]> {
    return this.local.list(ctx)
  }

  @Post()
  @Roles('contributor')
  async upload(@Ctx() ctx: RequestContext, @Req() req: Request): Promise<DriveFile> {
    return this.local.upload(ctx, req, {
      fileName: header(req, 'x-file-name'),
      mimeType: header(req, 'content-type') ?? '',
      width: header(req, 'x-media-width'),
      height: header(req, 'x-media-height'),
      durationSec: header(req, 'x-media-duration-sec'),
    })
  }

  @Post(':id/thumbnail')
  @Roles('contributor')
  async uploadThumbnail(@Ctx() ctx: RequestContext, @IdParam() id: string, @Req() req: Request): Promise<DriveFile> {
    return this.local.saveThumbnail(ctx, id, req, header(req, 'content-type') ?? '')
  }

  @Get(':id/thumbnail')
  async thumbnail(@Ctx() ctx: RequestContext, @IdParam() id: string, @Res() res: Response) {
    const image = await this.local.openThumbnail(ctx, id)
    res.set({ 'Content-Type': image.mimeType, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' })
    await pipeline(image.stream, res)
  }

  @Patch(':id')
  @Roles('contributor')
  @ResponseSchema(DriveFileSchema)
  rename(@Ctx() ctx: RequestContext, @IdParam() id: string, @ZBody(RenameMediaBodySchema) body: RenameMediaBody): Promise<DriveFile> {
    return this.local.rename(ctx, id, body.name)
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles('contributor')
  remove(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<void> {
    return this.local.remove(ctx, id)
  }
}
