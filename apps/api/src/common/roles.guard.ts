import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { roleAtLeast, type Role } from '@smm/shared'
import { forbidden } from './app-errors.js'
import { IS_PUBLIC } from './public.decorator.js'
import type { RequestWithContext } from './request-context.js'
import { MIN_ROLE } from './roles.decorator.js'

/** Global guard (after `SessionGuard`): compares the caller's role with `@Roles(min)`. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()]
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true
    const min = this.reflector.getAllAndOverride<Role | undefined>(MIN_ROLE, targets)
    if (!min) return true
    const req = context.switchToHttp().getRequest<RequestWithContext>()
    if (!req.ctx || !roleAtLeast(req.ctx.role, min)) throw forbidden('Your role doesn’t allow this action.', { requiredRole: min })
    return true
  }
}
