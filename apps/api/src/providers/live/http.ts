import { ProviderError } from '../provider-errors.js'

export type HttpOptions = Omit<RequestInit, 'body' | 'signal'> & {
  json?: unknown
  body?: RequestInit['body']
  timeoutMs?: number
  signal?: AbortSignal
  /** Extra attempts for 429/5xx/network errors (default 0 — BullMQ owns retries for publishing). */
  retries?: number
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Seconds or HTTP-date `Retry-After` → ms (capped at 60 s). */
export function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  const secs = Number(header)
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(header) - Date.now()
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 60_000) : undefined
}

/** HTTP status → ProviderError (401 → reauth; 429 → rate limited, retryable; 5xx → unavailable, retryable). */
export function providerErrorFor(status: number, message: string, retryAfter?: number): ProviderError {
  if (status === 401) return new ProviderError('ERR_REAUTH_REQUIRED', false, {}, status, message)
  if (status === 429) return new ProviderError('ERR_RATE_LIMITED', true, retryAfter ? { retryAfterMs: retryAfter } : {}, status, message)
  if (status >= 500) return new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, status, message)
  return new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: message.slice(0, 300) }, status, message)
}

/** `fetch` with a timeout, Retry-After aware retries and ProviderError mapping. Returns the raw Response. */
export async function http(url: string, opts: HttpOptions = {}): Promise<Response> {
  const { json, timeoutMs = 30_000, retries = 0, signal, headers, ...init } = opts
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    let res: Response
    try {
      res = await fetch(url, {
        ...init,
        headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: json !== undefined ? JSON.stringify(json) : init.body,
        signal: combined,
      })
    } catch (e) {
      if (signal?.aborted) throw e
      if (attempt < retries) {
        await sleep(500 * 2 ** attempt)
        continue
      }
      throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, `Network error calling ${new URL(url).host}: ${(e as Error).message}`)
    }
    if (res.ok) return res
    const wait = retryAfterMs(res.headers.get('retry-after'))
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await sleep(wait ?? 500 * 2 ** attempt)
      continue
    }
    const text = await res.text().catch(() => '')
    throw providerErrorFor(res.status, text || res.statusText, wait)
  }
}

/** `http()` + JSON body. */
export async function httpJson<T>(url: string, opts: HttpOptions = {}): Promise<T> {
  const res = await http(url, { ...opts, headers: { Accept: 'application/json', ...opts.headers } })
  return (await res.json()) as T
}
