import { pipeline } from 'node:stream/promises'
import { Controller, Delete, Get, HttpCode, Patch, Post, Put, Query, Req, Res } from '@nestjs/common'
import {
  ChangeDriveFolderBodySchema,
  CreateDriveFolderBodySchema,
  DriveConnectBodySchema,
  DriveConnectResultSchema,
  DriveFilesQuerySchema,
  DriveFileSchema,
  DriveFilesSchema,
  DriveFolderSchema,
  DriveFoldersSchema,
  DriveImagesSchema,
  DriveListingSchema,
  DriveStateSchema,
  DriveSyncResultSchema,
  RenameMediaBodySchema,
  type ChangeDriveFolderBody,
  type CreateDriveFolderBody,
  type DriveConnectBody,
  type DriveConnectResult,
  type DriveFile,
  type DriveFilesQuery,
  type DriveFolder,
  type DriveImages,
  type DriveListing,
  type DriveState,
  type DriveSyncResult,
  type RenameMediaBody,
} from '@smm/shared/drive'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { Public } from '../../common/public.decorator.js'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { IdParam, ZBody, ZQuery } from '../../common/zod.decorators.js'
import { DriveConnectService } from './drive-connect.service.js'
import { DriveService } from './drive.service.js'

/** `?size=` — longest side of the thumbnail in px (the preview asks for a sharp 1600; grid tiles use Drive's default). */
const ThumbnailQuerySchema = z.object({ size: z.coerce.number().int().min(64).max(2048).optional() })

/** Drive endpoints #14–#23 (DESIGN §5.2). Reads: viewer. Sync and edits: editor. Connect / disconnect / folder: admin. */
@Controller('drive')
export class DriveController {
  constructor(
    private readonly drive: DriveService,
    private readonly connector: DriveConnectService,
  ) {}

  /** #14 */
  @Get()
  @SandboxLatency(200)
  @ResponseSchema(DriveStateSchema)
  state(@Ctx() ctx: RequestContext): Promise<DriveState> {
    return this.drive.state(ctx)
  }

  /** #15 */
  @Get('folders')
  @SandboxLatency(200)
  @ResponseSchema(DriveFoldersSchema)
  folders(@Ctx() ctx: RequestContext): Promise<DriveFolder[]> {
    return this.drive.folders(ctx)
  }

  /** #16 — folder id or `shared` | `recent` | `starred`. */
  @Get('listings/:id')
  @SandboxLatency(200)
  @ResponseSchema(DriveListingSchema)
  listing(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<DriveListing> {
    return this.drive.listing(ctx, id)
  }

  /** #17 — `?ids=a,b` */
  @Get('files')
  @ResponseSchema(DriveFilesSchema)
  files(@Ctx() ctx: RequestContext, @ZQuery(DriveFilesQuerySchema) q: DriveFilesQuery): Promise<DriveFile[]> {
    return this.drive.filesByIds(ctx, q.ids)
  }

  /** Authenticated thumbnail bytes from the connected Drive. */
  @Get('files/:id/thumbnail')
  async thumbnail(@Ctx() ctx: RequestContext, @IdParam() id: string, @ZQuery(ThumbnailQuerySchema) q: { size?: number }, @Res() res: Response) {
    const image = await this.drive.thumbnail(ctx, id, q.size)
    res.set({ 'Content-Type': image.mimeType, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' })
    await pipeline(image.stream, res)
  }

  /** #18 — Settings logo / photo picker. */
  @Get('images')
  @ResponseSchema(DriveImagesSchema)
  images(@Ctx() ctx: RequestContext): Promise<DriveImages> {
    return this.drive.images(ctx)
  }

  /** #19 — sandbox: connected at once (`state`); live: `authorizeUrl` for the popup. */
  @Post('connect')
  @HttpCode(200)
  @Roles('admin')
  @SandboxLatency(900)
  @ResponseSchema(DriveConnectResultSchema)
  connect(
    @Ctx() ctx: RequestContext,
    @ZBody(DriveConnectBodySchema) body: DriveConnectBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DriveConnectResult> {
    return this.connector.start(ctx, body, { req, res })
  }

  /** #20 — public (bound to the browser + user that started the connect). */
  @Public()
  @Get('oauth/callback')
  async callback(@Query() q: Record<string, string | undefined>, @Req() req: Request, @Res() res: Response) {
    await this.connector.callback(q, { req, res })
  }

  /** #21 */
  @Post('disconnect')
  @HttpCode(200)
  @Roles('admin')
  @SandboxLatency(500)
  @ResponseSchema(DriveStateSchema)
  disconnect(@Ctx() ctx: RequestContext): Promise<DriveState> {
    return this.drive.disconnect(ctx)
  }

  /** #22 */
  @Post('sync')
  @HttpCode(200)
  @Roles('editor')
  @SandboxLatency(900)
  @ResponseSchema(DriveSyncResultSchema)
  sync(@Ctx() ctx: RequestContext): Promise<DriveSyncResult> {
    return this.drive.sync(ctx)
  }

  /** Rename a media file in Google Drive (full `drive` scope). */
  @Patch('files/:id')
  @Roles('editor')
  @SandboxLatency(400)
  @ResponseSchema(DriveFileSchema)
  renameFile(@Ctx() ctx: RequestContext, @IdParam() id: string, @ZBody(RenameMediaBodySchema) body: RenameMediaBody): Promise<DriveFile> {
    return this.drive.renameFile(ctx, id, body.name)
  }

  /** Move a media file to the Google Drive trash (full `drive` scope). */
  @Delete('files/:id')
  @HttpCode(204)
  @Roles('editor')
  @SandboxLatency(400)
  trashFile(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<void> {
    return this.drive.trashFile(ctx, id)
  }

  /** New folder in Google Drive (full `drive` scope). */
  @Post('folders')
  @Roles('editor')
  @SandboxLatency(400)
  @ResponseSchema(DriveFolderSchema)
  createFolder(@Ctx() ctx: RequestContext, @ZBody(CreateDriveFolderBodySchema) body: CreateDriveFolderBody): Promise<DriveFolder> {
    return this.drive.createFolder(ctx, body.parentId, body.name)
  }

  /** Rename a folder in Google Drive (full `drive` scope). */
  @Patch('folders/:id')
  @Roles('editor')
  @SandboxLatency(400)
  @ResponseSchema(DriveFolderSchema)
  renameFolder(@Ctx() ctx: RequestContext, @IdParam() id: string, @ZBody(RenameMediaBodySchema) body: RenameMediaBody): Promise<DriveFolder> {
    return this.drive.renameFolder(ctx, id, body.name)
  }

  /** #23 */
  @Put('folder')
  @Roles('admin')
  @SandboxLatency(500)
  @ResponseSchema(DriveStateSchema)
  changeFolder(@Ctx() ctx: RequestContext, @ZBody(ChangeDriveFolderBodySchema) body: ChangeDriveFolderBody): Promise<DriveState> {
    return this.drive.changeFolder(ctx, body.folderId)
  }
}
