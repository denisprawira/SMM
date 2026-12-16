import { applyDecorators, Injectable, UseGuards, type CanActivate } from '@nestjs/common'
import { AppConfig } from '../config/env.js'
import { notFound } from './app-errors.js'

/** 404 unless `PROVIDER_MODE=sandbox` and not production (dev endpoints, dev-login). */
@Injectable()
export class SandboxOnlyGuard implements CanActivate {
  constructor(private readonly cfg: AppConfig) {}
  canActivate(): boolean {
    if (!this.cfg.isSandbox || this.cfg.isProduction) throw notFound()
    return true
  }
}

export const SandboxOnly = () => applyDecorators(UseGuards(SandboxOnlyGuard))
