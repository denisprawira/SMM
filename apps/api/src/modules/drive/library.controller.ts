import { Controller, Get } from '@nestjs/common'
import { LibraryFilesQuerySchema, LibraryFilesSchema, type DriveFile, type LibraryFilesQuery } from '@smm/shared/library'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { ZQuery } from '../../common/zod.decorators.js'
import { DriveService } from './drive.service.js'

/** Content Library (#23b): media in the content folder's subtree, newest first. */
@Controller('library')
export class LibraryController {
  constructor(private readonly drive: DriveService) {}

  @Get('files')
  @SandboxLatency(900)
  @ResponseSchema(LibraryFilesSchema)
  files(@Ctx() ctx: RequestContext, @ZQuery(LibraryFilesQuerySchema) q: LibraryFilesQuery): Promise<DriveFile[]> {
    return this.drive.libraryFiles(ctx, q.folderId)
  }
}
