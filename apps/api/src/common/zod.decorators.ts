import { Body, Param, Query } from '@nestjs/common'
import { IdSchema } from '@smm/shared'
import type { ZodType } from 'zod'
import { ZodValidationPipe } from './zod.pipe.js'

/** `@ZBody(Schema) body: T` */
export const ZBody = <T>(schema: ZodType<T>) => Body(new ZodValidationPipe(schema))
/** `@ZQuery(Schema) query: T` */
export const ZQuery = <T>(schema: ZodType<T>) => Query(new ZodValidationPipe(schema))
/** `@ZParam('id', Schema) id: T` */
export const ZParam = <T>(name: string, schema: ZodType<T>) => Param(name, new ZodValidationPipe(schema))
/** `@IdParam() id: string` — `/^[A-Za-z0-9_-]{1,64}$/` (DESIGN §5.1). */
export const IdParam = (name = 'id') => Param(name, new ZodValidationPipe(IdSchema))
