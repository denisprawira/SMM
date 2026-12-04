import { Controller, Get, Put } from '@nestjs/common'
import { ProfileSchema, ProfileUpdateSchema, type Profile, type ProfileUpdate } from '@smm/shared/settings'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { ZBody } from '../../common/zod.decorators.js'
import { ProfileService } from './profile.service.js'

/** #56 `GET|PUT /api/me/profile` (own data: any role). */
@Controller('me/profile')
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  @Get()
  @SandboxLatency(250)
  @ResponseSchema(ProfileSchema)
  get(@Ctx() ctx: RequestContext): Promise<Profile> {
    return this.profile.get(ctx)
  }

  @Put()
  @SandboxLatency(500)
  @ResponseSchema(ProfileSchema)
  update(@Ctx() ctx: RequestContext, @ZBody(ProfileUpdateSchema) body: ProfileUpdate): Promise<Profile> {
    return this.profile.update(ctx, body)
  }
}
