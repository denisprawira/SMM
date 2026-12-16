import { ArgumentsHost, Catch, HttpException, Logger, type ExceptionFilter } from '@nestjs/common'
import type { ApiErrorBody } from '@smm/shared'
import type { Response } from 'express'
import { ZodError } from 'zod'
import { AppError } from './app-errors.js'

const HTTP_CODE: Record<number, string> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE',
  429: 'RATE_LIMITED',
}

type PrismaLikeError = { name: string; code: string; meta?: Record<string, unknown> }
const isPrismaKnown = (e: unknown): e is PrismaLikeError =>
  typeof e === 'object' && e !== null && (e as { name?: string }).name === 'PrismaClientKnownRequestError' && typeof (e as { code?: unknown }).code === 'string'

/** Maps every thrown error to `{ error: { code, message, details } }` (DESIGN §5.1). */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ApiException')

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>()
    const { status, body } = this.toBody(exception)
    if (status >= 500) this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception))
    if (res.headersSent) return
    res.status(status).json(body)
  }

  toBody(exception: unknown): { status: number; body: ApiErrorBody } {
    const make = (status: number, code: string, message: string, details: Record<string, unknown> = {}) => ({ status, body: { error: { code, message, details } } })
    if (exception instanceof AppError) return make(exception.status, exception.code, exception.message, exception.details)
    if (exception instanceof ZodError) return make(400, 'VALIDATION_FAILED', exception.issues[0]?.message ?? 'Invalid request', { issues: exception.issues })
    if (exception instanceof HttpException) {
      const status = exception.getStatus()
      const response = exception.getResponse()
      const raw = typeof response === 'string' ? response : ((response as { message?: unknown }).message ?? exception.message)
      const message = Array.isArray(raw) ? raw.join(', ') : String(raw)
      return make(status, HTTP_CODE[status] ?? (status >= 500 ? 'INTERNAL' : 'HTTP_ERROR'), status === 404 && message.startsWith('Cannot ') ? 'Not found.' : message)
    }
    if (isPrismaKnown(exception)) {
      if (exception.code === 'P2002') return make(409, 'CONFLICT', 'That already exists.', { target: exception.meta?.target ?? null })
      if (exception.code === 'P2025') return make(404, 'NOT_FOUND', 'Not found.')
    }
    return make(500, 'INTERNAL', 'Something went wrong on our side. Try again in a moment.')
  }
}
