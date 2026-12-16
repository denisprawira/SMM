import { ProviderError } from '../../provider-errors.js'
import type { OAuthProvider, ProviderDeps, ProviderProfile, TokenSet } from '../../provider.types.js'
import { httpJson } from '../http.js'
import { fetchTikTokUser, TIKTOK_API, tiktokProfileFromUser } from './profile.live.js'

const AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/'
export const TIKTOK_SCOPES = ['user.info.basic', 'user.info.profile', 'user.info.stats', 'video.publish', 'video.upload', 'video.list']

type TikTokTokenResponse = {
  access_token?: string
  expires_in?: number
  open_id?: string
  refresh_token?: string
  refresh_expires_in?: number
  scope?: string
  error?: string
  error_description?: string
}

/**
 * TikTok Login Kit v2 (DESIGN §6.4). Access tokens last 24 h, refresh tokens 365 days. PKCE is always sent: an app
 * registered as Desktop (the only type that accepts a localhost redirect URI) rejects the consent request without it.
 * TikTok expects the S256 challenge hex-encoded, not base64url as RFC 7636 says.
 */
export class TikTokOAuthProvider implements OAuthProvider {
  readonly id = 'tiktok' as const

  constructor(protected readonly deps: ProviderDeps) {}

  private get clientKey() {
    return this.deps.cfg.env.TIKTOK_CLIENT_KEY ?? ''
  }
  private get clientSecret() {
    return this.deps.cfg.env.TIKTOK_CLIENT_SECRET ?? ''
  }

  authorizeUrl(a: { state: string; codeChallenge?: string; redirectUri: string }): string {
    const params = new URLSearchParams({ client_key: this.clientKey, scope: TIKTOK_SCOPES.join(','), response_type: 'code', redirect_uri: a.redirectUri, state: a.state })
    if (a.codeChallenge) {
      // Same SHA-256 digest, re-encoded from RFC 7636 base64url to the hex TikTok checks against.
      params.set('code_challenge', Buffer.from(a.codeChallenge, 'base64url').toString('hex'))
      params.set('code_challenge_method', 'S256')
    }
    return `${AUTHORIZE_URL}?${params}`
  }

  private async token(form: Record<string, string>): Promise<TokenSet> {
    const t = await httpJson<TikTokTokenResponse>(`${TIKTOK_API}/v2/oauth/token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cache-Control': 'no-cache' },
      body: new URLSearchParams({ client_key: this.clientKey, client_secret: this.clientSecret, ...form }),
      retries: 1,
    }).catch((e: unknown) => {
      if (e instanceof ProviderError && /invalid_grant|invalid_request/i.test(e.message) && form.grant_type === 'refresh_token') {
        throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, e.providerStatus, 'TikTok needs the user to sign in again')
      }
      throw e
    })
    if (t.error || !t.access_token) {
      if (form.grant_type === 'refresh_token') throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 401, t.error_description || t.error || 'TikTok refused the refresh token')
      throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: t.error_description || t.error || 'No access token' }, 400)
    }
    return {
      accessToken: t.access_token,
      refreshToken: t.refresh_token,
      expiresAt: t.expires_in ? new Date(this.deps.clock.nowMs() + t.expires_in * 1000) : undefined,
      scopes: (t.scope ?? '').split(',').filter(Boolean),
    }
  }

  async exchange(a: { code: string; codeVerifier?: string; redirectUri: string }): Promise<TokenSet & { profiles: ProviderProfile[] }> {
    const tokens = await this.token({ code: a.code, grant_type: 'authorization_code', redirect_uri: a.redirectUri, ...(a.codeVerifier ? { code_verifier: a.codeVerifier } : {}) })
    const user = await fetchTikTokUser(tokens.accessToken)
    return { ...tokens, profiles: [tiktokProfileFromUser(user)] }
  }

  refresh(refreshToken: string): Promise<TokenSet> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken })
  }

  /** TikTok revokes with an access token; a refresh token (`rft.…`) is exchanged for one first. */
  async revoke(token: string): Promise<void> {
    const accessToken = token.startsWith('rft.') ? (await this.refresh(token)).accessToken : token
    await httpJson(`${TIKTOK_API}/v2/oauth/revoke/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_key: this.clientKey, client_secret: this.clientSecret, token: accessToken }),
    })
  }
}
