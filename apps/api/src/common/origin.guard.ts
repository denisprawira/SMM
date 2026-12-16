import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'
import { AppConfig } from '../config/env.js'
import { forbidden } from './app-errors.js'

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * CSRF defence on top of SameSite=Lax: every mutating request must carry an `Origin` (or `Referer`) equal to
 * `WEB_ORIGIN` / `PUBLIC_URL`. Runs first, before the session guard.
 */
@Injectable()
export class OriginGuard implements CanActivate {
  constructor(private readonly cfg: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>()
    if (SAFE.has(req.method)) return true
    const origin = req.headers.origin ?? originOf(req.headers.referer)
    if (origin && this.cfg.allowedOrigins.includes(origin)) return true
    throw forbidden('Cross-site request blocked.', { reason: 'origin' })
  }
}

function originOf(url: string | undefined) {
  if (!url) return undefined
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}
