import { Controller, Get, Patch } from '@nestjs/common'
import { IntegrationsDataSchema, PublishingDefaultsSchema, UpdatePublishingDefaultBodySchema, type IntegrationsData, type PublishingDefaults, type UpdatePublishingDefaultBody } from '@smm/shared/settings'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { ZBody } from '../../common/zod.decorators.js'
import { IntegrationsService } from './integrations.service.js'

/** #61–#62 */
@Controller('settings')
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  /** #61 */
  @Get('integrations')
  @SandboxLatency(250)
  @ResponseSchema(IntegrationsDataSchema)
  get(@Ctx() ctx: RequestContext): Promise<IntegrationsData> {
    return this.integrations.get(ctx)
  }

  /** #62 */
  @Patch('publishing-defaults')
  @Roles('admin')
  @SandboxLatency(300)
  @ResponseSchema(PublishingDefaultsSchema)
  setDefault(@Ctx() ctx: RequestContext, @ZBody(UpdatePublishingDefaultBodySchema) body: UpdatePublishingDefaultBody): Promise<PublishingDefaults> {
    return this.integrations.setDefault(ctx, body.key, body.on)
  }
}
