import { readBody, retryAfterOf, send } from '../../../modules/publishing/pipeline/live-http.js'
import { rangeChunks, type PipelineContext } from '../../../modules/publishing/pipeline/publisher-kit.js'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, ProviderDeps } from '../../provider.types.js'
import { graphBase } from './profile.live.js'

/** Graph API error object (`{ error: { … } }`). */
export type GraphError = { message?: string; type?: string; code?: number; error_subcode?: number; is_transient?: boolean; error_user_msg?: string }

type Params = Record<string, string | number | boolean | undefined>

const RATE_CODES = new Set([4, 17, 32, 613])

/**
 * Graph error → ProviderError (REVIEW W5-6): 190/102/463/467 = invalid or expired token → `ERR_TOKEN_EXPIRED`;
 * 10 and 200–299 = permission missing → `ERR_PERMISSION_REVOKED`; 4/17/32/613/80001–80014 = throttled; transient or
 * 5xx → retryable `ERR_PROVIDER_UNAVAILABLE`; everything else → `ERR_PLATFORM_REJECTED` with Meta's message.
 */
export function metaPublishError(status: number, err: GraphError | undefined, text: string, ctx: { account: { name: string } }, retryAfter?: number): ProviderError {
  const code = err?.code
  // Meta's edge sometimes answers with an HTML error page — never show that markup to the user.
  const message = err?.error_user_msg || err?.message || (text.trimStart().startsWith('<') ? '' : text) || `HTTP ${status}`
  if (code === 190 || code === 102 || code === 463 || code === 467) return new ProviderError('ERR_TOKEN_EXPIRED', false, { account: ctx.account.name }, status, message)
  if (code === 10 || (code !== undefined && code >= 200 && code < 300)) return new ProviderError('ERR_PERMISSION_REVOKED', false, { page: ctx.account.name }, status, message)
  if ((code !== undefined && (RATE_CODES.has(code) || (code >= 80001 && code <= 80014))) || status === 429)
    return new ProviderError('ERR_RATE_LIMITED', true, { retryAfterMs: retryAfter ?? 60_000 }, status, message)
  if (err?.error_subcode === 2207042) return new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: 'Instagram’s daily publishing limit for this account is reached' }, status, message)
  if (err?.is_transient || code === 1 || code === 2 || status >= 500) return new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, status, message)
  if (status === 401) return new ProviderError('ERR_TOKEN_EXPIRED', false, { account: ctx.account.name }, status, message)
  return new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: message.slice(0, 300) }, status, message)
}

/**
 * `DELETE /{id}` — Instagram media, Page posts and Page videos. Meta's 100/33 means "does not exist, cannot be loaded
 * due to missing permissions, or does not support this operation", so it only counts as already deleted when the
 * object can no longer be read either; a readable object means the delete was refused (missing permission).
 */
export async function graphDelete(deps: ProviderDeps, account: Pick<AccountCreds, 'name' | 'accessToken'>, id: string): Promise<void> {
  const token = await account.accessToken()
  const url = (params: Record<string, string>) => `${graphBase(deps)}/${encodeURIComponent(id)}?${new URLSearchParams({ ...params, access_token: token })}`
  const res = await send(url({}), { method: 'DELETE', signal: AbortSignal.timeout(30_000) })
  const { text, json } = await readBody(res)
  const err = (json as { error?: GraphError } | null)?.error
  if (res.ok && !err) return
  if (err?.code === 100 && err.error_subcode === 33) {
    const still = await send(url({ fields: 'id' }), { method: 'GET', signal: AbortSignal.timeout(30_000) })
    if (!still.ok) return
    throw new ProviderError('ERR_PERMISSION_REVOKED', false, { page: account.name }, res.status, err.message)
  }
  throw metaPublishError(res.status, err, text, { account })
}

/** Graph API calls of one publish run (token from the account; `graph-video` host for resumable Page videos). */
export class GraphClient {
  constructor(
    private readonly deps: ProviderDeps,
    private readonly ctx: PipelineContext,
  ) {}

  get version() {
    return this.deps.cfg.env.META_GRAPH_VERSION
  }

  url(path: string, host: 'graph' | 'graph-video' = 'graph') {
    const base = graphBase(this.deps)
    return `${host === 'graph-video' ? base.replace('://graph.', '://graph-video.') : base}/${path.replace(/^\//, '')}`
  }

  async get<T>(path: string, params: Params = {}): Promise<T> {
    const token = await this.ctx.account.accessToken()
    return this.handle<T>(await send(`${this.url(path)}?${query({ ...params, access_token: token })}`, { method: 'GET', signal: this.ctx.signal, timeoutMs: 30_000 }))
  }

  /** Form-encoded POST (or multipart when `form` is given; the token is added to it). */
  async post<T>(path: string, params: Params = {}, o: { host?: 'graph' | 'graph-video'; form?: FormData; timeoutMs?: number } = {}): Promise<T> {
    const token = await this.ctx.account.accessToken()
    let body: FormData | URLSearchParams
    if (o.form) {
      for (const [k, v] of Object.entries(params)) if (v !== undefined) o.form.append(k, String(v))
      o.form.append('access_token', token)
      body = o.form
    } else {
      body = query({ ...params, access_token: token })
    }
    return this.handle<T>(await send(this.url(path, o.host), { method: 'POST', body, signal: this.ctx.signal, timeoutMs: o.timeoutMs ?? 60_000 }))
  }

  /**
   * Resumable upload to `rupload.facebook.com` (Instagram Reels, Facebook Reels): the Drive bytes from `offset` are
   * streamed as the request body; progress is reported against the whole file.
   */
  async rupload(url: string, size: number, offset = 0): Promise<void> {
    const token = await this.ctx.account.accessToken()
    const res = await send(url, {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, offset: String(offset), file_size: String(size), 'Content-Length': String(size - offset) },
      body: await rangeChunks(this.ctx, 0, { start: offset, end: size - 1 }, { base: offset, total: size }),
      signal: this.ctx.signal,
      timeoutMs: 30 * 60_000,
    })
    const { text, json } = await readBody(res)
    const debug = (json as { debug_info?: { retriable?: boolean; message?: string } } | null)?.debug_info
    if (res.ok && !debug && !(json as { error?: unknown } | null)?.error) return
    if (debug) throw new ProviderError(debug.retriable ? 'ERR_PROVIDER_UNAVAILABLE' : 'ERR_PLATFORM_REJECTED', !!debug.retriable, debug.retriable ? {} : { reason: debug.message ?? 'upload rejected' }, res.status, debug.message)
    // A bare edge error page ("4xx Client Error — The request could not be processed") carries no reason: retry the
    // whole upload with a fresh container instead of failing the post for good.
    if (!json) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, res.status, `Meta’s upload server refused the video (HTTP ${res.status})`)
    throw metaPublishError(res.status, (json as { error?: GraphError } | null)?.error, text, this.ctx, retryAfterOf(res))
  }

  private async handle<T>(res: Response): Promise<T> {
    const { text, json } = await readBody(res)
    const err = (json as { error?: GraphError } | null)?.error
    if (res.ok && !err) return (json ?? {}) as T
    throw metaPublishError(res.status, err, text, this.ctx, retryAfterOf(res))
  }
}

const query = (p: Params) => new URLSearchParams(Object.entries(p).flatMap(([k, v]): [string, string][] => (v === undefined ? [] : [[k, String(v)]])))
