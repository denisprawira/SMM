import { Controller, Get } from '@nestjs/common'
import { SessionSchema, type Session } from '@smm/shared'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { SessionService } from './session.service.js'

@Controller('session')
export class SessionController {
  constructor(private readonly session: SessionService) {}

  /** #6 */
  @Get()
  @SandboxLatency(150)
  @ResponseSchema(SessionSchema)
  get(@Ctx() ctx: RequestContext): Promise<Session> {
    return this.session.get(ctx)
  }
}
