import { Injectable, SetMetadata, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { delay, type Observable } from 'rxjs'
import { AppConfig } from '../config/env.js'

export const SANDBOX_LATENCY = 'relay:sandbox-latency'
/** Replays the web mock's latency for this handler when `SANDBOX_LATENCY=mock` (sandbox only). */
export const SandboxLatency = (ms: number) => SetMetadata(SANDBOX_LATENCY, ms)

@Injectable()
export class SandboxLatencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly cfg: AppConfig,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!this.cfg.sandboxLatency) return next.handle()
    const ms = this.reflector.getAllAndOverride<number | undefined>(SANDBOX_LATENCY, [context.getHandler(), context.getClass()])
    return ms ? next.handle().pipe(delay(ms)) : next.handle()
  }
}
