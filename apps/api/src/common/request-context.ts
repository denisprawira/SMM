import { createParamDecorator, type ExecutionContext } from '@nestjs/common'
import type { Role } from '@smm/shared'
import type { Request } from 'express'
import { unauthenticated } from './app-errors.js'

/** Who is calling, resolved by `SessionGuard`. Every service method takes it first and scopes queries by `workspaceId`. */
export type RequestContext = {
  userId: string
  workspaceId: string
  role: Role
  membershipId: string
  sessionId: string
  /** Account access (Settings › Team). Owner/admin always have every account. */
  accessAll: boolean
  accessAccountIds: string[]
}

export type RequestWithContext = Request & { ctx?: RequestContext }

/** `true` when the caller may publish to `accountId`. */
export const canAccessAccount = (ctx: Pick<RequestContext, 'role' | 'accessAll' | 'accessAccountIds'>, accountId: string) =>
  ctx.role === 'owner' || ctx.role === 'admin' || ctx.accessAll || ctx.accessAccountIds.includes(accountId)

/** `@Ctx() ctx: RequestContext` */
export const Ctx = createParamDecorator((_data: unknown, host: ExecutionContext): RequestContext => {
  const req = host.switchToHttp().getRequest<RequestWithContext>()
  if (!req.ctx) throw unauthenticated()
  return req.ctx
})
