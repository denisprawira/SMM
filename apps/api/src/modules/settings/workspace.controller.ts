import { Controller, Get, Put } from '@nestjs/common'
import { WorkspaceSettingsSchema, WorkspaceUpdateSchema, type WorkspaceSettings } from '@smm/shared/settings'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { ZBody } from '../../common/zod.decorators.js'
import { WorkspaceService } from './workspace.service.js'

/** #50 `GET|PUT /api/settings/workspace` */
@Controller('settings/workspace')
export class WorkspaceController {
  constructor(private readonly workspace: WorkspaceService) {}

  @Get()
  @SandboxLatency(250)
  @ResponseSchema(WorkspaceSettingsSchema)
  get(@Ctx() ctx: RequestContext): Promise<WorkspaceSettings> {
    return this.workspace.get(ctx)
  }

  @Put()
  @Roles('admin')
  @SandboxLatency(500)
  @ResponseSchema(WorkspaceSettingsSchema)
  update(@Ctx() ctx: RequestContext, @ZBody(WorkspaceUpdateSchema) body: WorkspaceSettings): Promise<WorkspaceSettings> {
    return this.workspace.update(ctx, body)
  }
}
