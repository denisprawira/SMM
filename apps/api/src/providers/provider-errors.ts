import type { JobErrorCode } from '@smm/shared'

export type ProviderErrorCode = JobErrorCode | 'ERR_REAUTH_REQUIRED' | 'ERR_PROVIDER_UNAVAILABLE' | 'ERR_RATE_LIMITED' | 'ERR_UNKNOWN'

/**
 * Every failure a provider reports. `retryable` drives BullMQ auto-retry; `params` feed the JobError catalog
 * (`jobError(code, platform, params)`); `providerStatus` is the platform's HTTP status (analytics sync codes).
 */
export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    readonly retryable: boolean,
    readonly params: Record<string, string | number> = {},
    readonly providerStatus?: number,
    message?: string,
  ) {
    super(message ?? code)
    this.name = 'ProviderError'
  }
}

/** Thrown from `onProgress` / pre-publish checks once a target was cancelled. */
export class CancelledError extends Error {
  constructor(readonly targetId: string) {
    super(`Target ${targetId} was cancelled`)
    this.name = 'CancelledError'
  }
}

/** Placeholder implementation (foundation stubs until the owning package fills them in). */
export class NotImplementedProviderError extends Error {
  constructor(readonly what: string) {
    super(`${what} is not implemented yet`)
    this.name = 'NotImplementedProviderError'
  }
}

export const notImplemented = (what: string) => new NotImplementedProviderError(what)
export const isProviderError = (e: unknown): e is ProviderError => e instanceof ProviderError
