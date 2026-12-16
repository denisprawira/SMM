import { Injectable, Logger, SetMetadata, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { map, type Observable } from 'rxjs'
import type { ZodType } from 'zod'
import { AppConfig } from '../config/env.js'
import { AppError } from './app-errors.js'

export const RESPONSE_SCHEMA = 'relay:response-schema'
/**
 * Declares the shared contract a handler returns. Checked by `ResponseSchemaInterceptor` according to
 * `RESPONSE_VALIDATION`: `log` (dev default) logs drift, `strict` (e2e) turns drift into a 500, `off` (prod) skips.
 */
export const ResponseSchema = (schema: ZodType) => SetMetadata(RESPONSE_SCHEMA, schema)

@Injectable()
export class ResponseSchemaInterceptor implements NestInterceptor {
  private readonly logger = new Logger('ResponseSchema')
  constructor(
    private readonly reflector: Reflector,
    private readonly cfg: AppConfig,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const mode = this.cfg.responseValidation
    const schema = mode === 'off' ? undefined : this.reflector.get<ZodType | undefined>(RESPONSE_SCHEMA, context.getHandler())
    if (!schema) return next.handle()
    const where = `${context.getClass().name}.${context.getHandler().name}`
    return next.handle().pipe(
      map((value: unknown) => {
        const r = schema.safeParse(value)
        if (r.success) return value
        const issues = r.error.issues.slice(0, 5)
        this.logger.warn(`Response contract drift in ${where}: ${JSON.stringify(issues)}`)
        if (mode === 'strict') throw new AppError(500, 'INTERNAL', `Response contract drift in ${where}`, { issues })
        return value
      }),
    )
  }
}
