import { retryAfterMs } from '../../../providers/live/http.js'
import { ProviderError } from '../../../providers/provider-errors.js'

/**
 * Raw `fetch` for live publishers: timeout + abort + network-error mapping, but the Response is returned whatever
 * its status (resumable protocols use 206/308). Streaming bodies (`AsyncIterable<Uint8Array>`) need `duplex: 'half'`,
 * which this sets automatically. Uploads never retry here — BullMQ and the resume logic own retries.
 */
export async function send(url: string, init: Omit<RequestInit, 'signal'> & { signal: AbortSignal; timeoutMs?: number }): Promise<Response> {
  const { timeoutMs = 120_000, signal, ...rest } = init
  const streaming = rest.body != null && typeof rest.body === 'object' && Symbol.asyncIterator in (rest.body as object)
  try {
    return await fetch(url, { ...rest, ...(streaming ? { duplex: 'half' as const } : {}), signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) })
  } catch (e) {
    if (signal.aborted) throw signal.reason ?? e
    throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, `Network error calling ${new URL(url).host}: ${(e as Error).message}`)
  }
}

/** Body as text + parsed JSON (null when not JSON). */
export async function readBody(res: Response): Promise<{ text: string; json: unknown }> {
  const text = await res.text().catch(() => '')
  try {
    return { text, json: text ? JSON.parse(text) : null }
  } catch {
    return { text, json: null }
  }
}

/** JSON body of a response (`{}` when empty or not JSON). */
export async function jsonOf<T = Record<string, unknown>>(res: Response): Promise<T> {
  const { json } = await readBody(res)
  return (json && typeof json === 'object' ? json : {}) as T
}

/** Retry-After of a response (ms, capped at 60 s). */
export const retryAfterOf = (res: Response) => retryAfterMs(res.headers.get('retry-after'))

/** Generic status mapping used when a platform's error body says nothing more specific. */
export function statusError(status: number, message: string, retryAfter?: number): ProviderError {
  if (status === 401) return new ProviderError('ERR_REAUTH_REQUIRED', false, {}, status, message)
  if (status === 429) return new ProviderError('ERR_RATE_LIMITED', true, retryAfter ? { retryAfterMs: retryAfter } : {}, status, message)
  if (status >= 500) return new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, status, message)
  return new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: message.slice(0, 300) }, status, message)
}

/** "image/jpeg" → "JPG" (for `imagePublishIssue`). */
export function formatOfMime(mime: string): string {
  const sub = (mime.split('/')[1] ?? '').toLowerCase()
  if (sub === 'jpeg' || sub === 'jpg' || sub === 'pjpeg') return 'JPG'
  if (sub === 'quicktime') return 'MOV'
  return sub.toUpperCase()
}

/** Bearer header. */
export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })
