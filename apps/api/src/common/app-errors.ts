import { ERROR_STATUS, type ApiErrorCode } from '@smm/shared'

/** Every intentional API error. `message` is shown to users as-is, so write it as a sentence. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode | (string & {}),
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'AppError'
  }

  static of(code: ApiErrorCode, message: string, details?: Record<string, unknown>) {
    return new AppError(ERROR_STATUS[code], code, message, details)
  }
}

export const badRequest = (message: string, details?: Record<string, unknown>) => AppError.of('VALIDATION_FAILED', message, details)
export const unauthenticated = (message = 'Sign in to continue.') => AppError.of('UNAUTHENTICATED', message)
export const forbidden = (message = 'You don’t have permission to do that.', details?: Record<string, unknown>) => AppError.of('FORBIDDEN', message, details)
export const notFound = (message = 'Not found.', details?: Record<string, unknown>) => AppError.of('NOT_FOUND', message, details)
export const conflict = (message: string, details?: Record<string, unknown>) => AppError.of('CONFLICT', message, details)
export const invalidTransition = (message: string, details?: Record<string, unknown>) => AppError.of('INVALID_TRANSITION', message, details)
export const unprocessable = (message: string, details?: Record<string, unknown>) => AppError.of('UNPROCESSABLE', message, details)
