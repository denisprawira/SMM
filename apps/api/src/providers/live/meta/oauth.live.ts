import { ProviderError } from '../../provider-errors.js'
import type { OAuthProvider, ProviderDeps, ProviderProfile, TokenSet } from '../../provider.types.js'
import { http, httpJson } from '../http.js'
import { facebookProfileFromPage, graphBase, IG_FIELDS, instagramProfileFromUser, metaReauthOn, PAGE_FIELDS, type MetaPage } from './profile.live.js'

/** Instagram Graph API (via Facebook Login for Business) + Facebook Pages scopes — one consent covers both. */
export const META_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  /** Delete Instagram media (IG Media Deleting API). */
  'instagram_manage_contents',
  'instagram_manage_insights',
  /** Read and reply to comments (Engagement page). */
  'instagram_manage_comments',
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  /** Read comments people leave on the page's posts (Engagement page). */
  'pages_read_user_content',
  /** Reply to those comments as the page (Engagement page). */
  'pages_manage_engagement',
  'read_insights',
  'business_management',
]

/** Long-lived user tokens last ~60 days. */
const LONG_LIVED_FALLBACK_S = 60 * 86_400

type ProfileWithTokens = ProviderProfile & { tokens?: TokenSet }
type MetaTokenResponse = { access_token: string; token_type?: string; expires_in?: number }

/**
 * The stored "refresh token" of a Meta account packs the Page id with the long-lived user token, so `refresh()` can
 * renew the user token and derive that Page's token again (the access token of an Instagram account is the token of
 * its linked Page, which the Instagram Graph API accepts).
 */
export function packMetaRefresh(pageId: string | null, userToken: string) {
  return `meta1:${Buffer.from(JSON.stringify({ p: pageId, u: userToken })).toString('base64url')}`
}
export function unpackMetaRefresh(token: string): { pageId: string | null; userToken: string } {
  if (!token.startsWith('meta1:')) return { pageId: null, userToken: token }
  try {
    const v = JSON.parse(Buffer.from(token.slice(6), 'base64url').toString('utf8')) as { p?: unknown; u?: unknown }
    return { pageId: typeof v.p === 'string' ? v.p : null, userToken: typeof v.u === 'string' ? v.u : '' }
  } catch {
    return { pageId: null, userToken: '' }
  }
}

/**
 * Meta (Facebook Login for Business) for Instagram and Facebook Pages (DESIGN §6.2, §6.4). The code is exchanged for
 * a short-lived user token, then for a long-lived one (60 days, `fb_exchange_token`). Every Page of the user becomes
 * a Facebook profile and every linked Instagram professional account an Instagram profile; each carries its own
 * tokens (`profile.tokens`). There is no silent refresh after expiry, so the accounts' reauth window opens 3 days
 * before `tokenExpiresAt`.
 */
export class MetaOAuthProvider implements OAuthProvider {
  readonly id = 'meta' as const

  constructor(protected readonly deps: ProviderDeps) {}

  private get graph() {
    return graphBase(this.deps)
  }
  private get appId() {
    return this.deps.cfg.env.META_APP_ID ?? ''
  }
  private get appSecret() {
    return this.deps.cfg.env.META_APP_SECRET ?? ''
  }

  authorizeUrl(a: { state: string; redirectUri: string; reauth?: boolean }): string {
    const params = new URLSearchParams({ client_id: this.appId, redirect_uri: a.redirectUri, state: a.state, response_type: 'code', scope: META_SCOPES.join(',') })
    if (a.reauth) params.set('auth_type', 'rerequest')
    return `https://www.facebook.com/${this.deps.cfg.env.META_GRAPH_VERSION}/dialog/oauth?${params}`
  }

  private async longLived(userToken: string): Promise<MetaTokenResponse> {
    const params = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: this.appId, client_secret: this.appSecret, fb_exchange_token: userToken })
    return httpJson<MetaTokenResponse>(`${this.graph}/oauth/access_token?${params}`, { retries: 1 }).catch(metaReauthOn)
  }

  private expiry(t: MetaTokenResponse) {
    return new Date(this.deps.clock.nowMs() + (t.expires_in ?? LONG_LIVED_FALLBACK_S) * 1000)
  }

  private async pages(userToken: string): Promise<MetaPage[]> {
    const fields = `${PAGE_FIELDS},access_token,instagram_business_account{${IG_FIELDS}}`
    let url: string | undefined = `${this.graph}/me/accounts?${new URLSearchParams({ fields, limit: '100', access_token: userToken })}`
    const out: MetaPage[] = []
    for (let i = 0; url && i < 10; i++) {
      const res: { data?: MetaPage[]; paging?: { next?: string } } = await httpJson<{ data?: MetaPage[]; paging?: { next?: string } }>(url, { retries: 1 }).catch(metaReauthOn)
      out.push(...(res.data ?? []))
      url = res.paging?.next
    }
    return out
  }

  private async grantedScopes(userToken: string): Promise<string[]> {
    const res = await httpJson<{ data?: { permission: string; status: string }[] }>(`${this.graph}/me/permissions?${new URLSearchParams({ access_token: userToken })}`).catch(() => ({ data: [] }))
    const granted = (res.data ?? []).filter((p) => p.status === 'granted').map((p) => p.permission)
    return granted.length ? granted : META_SCOPES
  }

  async exchange(a: { code: string; redirectUri: string }): Promise<TokenSet & { profiles: ProviderProfile[] }> {
    const short = await httpJson<MetaTokenResponse>(
      `${this.graph}/oauth/access_token?${new URLSearchParams({ client_id: this.appId, client_secret: this.appSecret, redirect_uri: a.redirectUri, code: a.code })}`,
    )
    const long = await this.longLived(short.access_token)
    const expiresAt = this.expiry(long)
    const [me, pages, scopes] = await Promise.all([
      httpJson<{ id: string }>(`${this.graph}/me?${new URLSearchParams({ fields: 'id,name', access_token: long.access_token })}`).catch(metaReauthOn),
      this.pages(long.access_token),
      this.grantedScopes(long.access_token),
    ])
    const profiles: ProfileWithTokens[] = []
    for (const page of pages) {
      if (!page.access_token) continue
      const tokens: TokenSet = { accessToken: page.access_token, refreshToken: packMetaRefresh(page.id, long.access_token), expiresAt, scopes }
      profiles.push({ ...facebookProfileFromPage(page, me.id), tokens })
      if (page.instagram_business_account?.id) profiles.push({ ...instagramProfileFromUser(page.instagram_business_account, page.id, me.id), tokens })
    }
    return { accessToken: long.access_token, refreshToken: packMetaRefresh(null, long.access_token), expiresAt, scopes, profiles }
  }

  /** Renew the long-lived user token while it is still valid and derive the Page token again. */
  async refresh(refreshToken: string): Promise<TokenSet> {
    const { pageId, userToken } = unpackMetaRefresh(refreshToken)
    if (!userToken) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 401, 'No Meta user token stored')
    const long = await this.longLived(userToken)
    const expiresAt = this.expiry(long)
    if (!pageId) return { accessToken: long.access_token, refreshToken: packMetaRefresh(null, long.access_token), expiresAt, scopes: [] }
    const page = await httpJson<{ access_token?: string }>(`${this.graph}/${pageId}?${new URLSearchParams({ fields: 'access_token', access_token: long.access_token })}`).catch(metaReauthOn)
    if (!page.access_token) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 403, 'The Page is no longer available to this Facebook user')
    return { accessToken: page.access_token, refreshToken: packMetaRefresh(pageId, long.access_token), expiresAt, scopes: [] }
  }

  /** Revokes the app's permissions for the Meta user (every Page / Instagram account of that consent). */
  async revoke(token: string): Promise<void> {
    const { userToken } = unpackMetaRefresh(token)
    if (!userToken) return
    await http(`${this.graph}/me/permissions?${new URLSearchParams({ access_token: userToken })}`, { method: 'DELETE' }).catch((e: unknown) => {
      if (e instanceof ProviderError && e.providerStatus === 400) return // token already invalid
      throw e
    })
  }
}
