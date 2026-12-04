import { BadRequestException, NotFoundException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ApiExceptionFilter } from './api-exception.filter.js'
import { AppError } from './app-errors.js'

const f = new ApiExceptionFilter()

describe('ApiExceptionFilter', () => {
  it('AppError keeps status, code, message, details', () => {
    expect(f.toBody(AppError.of('IN_THE_PAST', 'Can’t move into the past', { at: 'x' }))).toEqual({ status: 422, body: { error: { code: 'IN_THE_PAST', message: 'Can’t move into the past', details: { at: 'x' } } } })
  })
  it('Nest HttpExceptions', () => {
    expect(f.toBody(new NotFoundException('Cannot GET /api/x'))).toEqual({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found.', details: {} } } })
    expect(f.toBody(new BadRequestException('Bad'))).toMatchObject({ status: 400, body: { error: { code: 'VALIDATION_FAILED', message: 'Bad' } } })
  })
  it('Prisma P2002 → 409, P2025 → 404', () => {
    const p = (code: string) => Object.assign(new Error('x'), { name: 'PrismaClientKnownRequestError', code, meta: { target: ['slug'] } })
    expect(f.toBody(p('P2002'))).toMatchObject({ status: 409, body: { error: { code: 'CONFLICT', details: { target: ['slug'] } } } })
    expect(f.toBody(p('P2025'))).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } })
  })
  it('ZodError → 400; anything else → 500 without leaking internals', () => {
    const zerr = z.object({ a: z.string() }).safeParse({}).error!
    expect(f.toBody(zerr).status).toBe(400)
    expect(f.toBody(new Error('db password is hunter2'))).toEqual({ status: 500, body: { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again in a moment.', details: {} } } })
  })
})
