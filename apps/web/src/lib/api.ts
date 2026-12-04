/** HTTP transport to the Relay API (`/api`, proxied by Vite to apps/api). */

/** A non-2xx API response: `{ error: { code, message, details } }` (message is human readable). */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}
export const isApiError = (e: unknown, status?: number): e is ApiError => e instanceof ApiError && (status === undefined || e.status === status)

type QueryValue = string | number | boolean | readonly string[] | undefined | null
export type Query = Record<string, QueryValue>

export type ApiRequestInit = Omit<RequestInit, 'body'> & { json?: unknown; query?: Query }

function buildUrl(path: string, query?: Query) {
  const url = new URL(path, window.location.origin)
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null) continue
    url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v))
  }
  return url
}

async function toApiError(res: Response): Promise<ApiError> {
  const body: unknown = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => null) : await res.text().catch(() => '')
  const error = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error
  return new ApiError(res.status, error?.code ?? 'HTTP_ERROR', error?.message ?? (res.statusText || 'Request failed'), error?.details)
}

/** JSON request; resolves with the parsed body (`undefined` for 204), rejects with `ApiError`. */
export async function apiRequest<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
  const { json, query, headers, ...rest } = init
  const res = await fetch(buildUrl(path, query), {
    ...rest,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  })
  if (!res.ok) throw await toApiError(res)
  if (res.status === 204) return undefined as T
  return (res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()) as T
}

/** Binary upload request; resolves with parsed JSON body, rejects with `ApiError`. */
export async function apiUpload<T>(path: string, body: BodyInit, init: Omit<RequestInit, 'body' | 'method'> & { method?: string; query?: Query } = {}): Promise<T> {
  const { query, headers, method = 'POST', ...rest } = init
  const res = await fetch(buildUrl(path, query), {
    ...rest,
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...headers },
    body,
  })
  if (!res.ok) throw await toApiError(res)
  if (res.status === 204) return undefined as T
  return (res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()) as T
}

/** File download (CSV export): blob + `X-Total-Count` + filename from Content-Disposition. */
export async function apiDownload(path: string, query?: Query): Promise<{ blob: Blob; total: number; filename: string }> {
  const res = await fetch(buildUrl(path, query), { credentials: 'include' })
  if (!res.ok) throw await toApiError(res)
  const disposition = res.headers.get('content-disposition') ?? ''
  const filename = /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? 'download'
  return { blob: await res.blob(), total: Number(res.headers.get('x-total-count') ?? 0), filename }
}
