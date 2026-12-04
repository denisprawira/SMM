import type { PipeTransform } from '@nestjs/common'
import { firstIssueMessage } from '@smm/shared'
import type { ZodType } from 'zod'
import { AppError } from './app-errors.js'

/** Validates (and transforms/defaults) a request part with a shared zod schema → 400 VALIDATION_FAILED. */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const r = this.schema.safeParse(value)
    if (!r.success) throw new AppError(400, 'VALIDATION_FAILED', firstIssueMessage(r.error), { issues: r.error.issues })
    return r.data
  }
}
