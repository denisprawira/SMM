import { ProviderError } from '../../provider-errors.js'
import type { OAuthProvider, ProviderDeps, ProviderProfile, TokenSet } from '../../provider.types.js'
import { http, httpJson } from '../http.js'

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

/** Full `drive`: the Library renames and trashes the customer's files and creates folders (a Google restricted scope). */
export const DRIVE_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/drive']

type GoogleTokenResponse = { access_token: string; expires_in?: number; refresh_token?: string; scope?: string; id_token?: string; token_type?: string }

/** `invalid_grant` (revoked / expired refresh token, password change) → the user has to consent again. */
function reauthOnInvalidGrant(e: unknown): never {
  if (e instanceof ProviderError && /invalid_grant|invalid_token|unauthorized_client/i.test(e.message)) {
    throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, e.providerStatus ?? 400, 'Google needs the user to sign in again')
  }
  throw e
}

/**
 * Google OAuth 2.0 web-server flow with PKCE S256, `access_type=offline` and `prompt=consent` (so a refresh token is
 * always returned). Shared by Drive (`google-drive`) and YouTube (`youtube`), which differ only in scopes and in
 * the profiles they read after the exchange. Plain `fetch` (via `http.ts`) so errors map to `ProviderError`.
 */
export abstract class GoogleOAuthBase implements OAuthProvider {
  abstract readonly id: 'google-drive' | 'youtube'
  protected abstract readonly scopes: string[]

  constructor(protected readonly deps: ProviderDeps) {}

  protected get clientId() {
    return this.deps.cfg.env.GOOGLE_CLIENT_ID ?? ''
  }
  protected get clientSecret() {
    return this.deps.cfg.env.GOOGLE_CLIENT_SECRET ?? ''
  }

  authorizeUrl(a: { state: string; codeChallenge?: string; redirectUri: string; reauth?: boolean }): string {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: a.redirectUri,
      response_type: 'code',
      scope: this.scopes.join(' '),
      state: a.state,
      access_type: 'offline',
      include_granted_scopes: 'true',
      // consent → a refresh token every time; select_account lets Brand channel owners pick the right identity.
      prompt: 'consent select_account',
    })
    if (a.codeChallenge) {
      params.set('code_challenge', a.codeChallenge)
      params.set('code_challenge_method', 'S256')
    }
    return `${AUTHORIZE_URL}?${params}`
  }

  protected async tokenRequest(form: Record<string, string>): Promise<GoogleTokenResponse> {
    return httpJson<GoogleTokenResponse>(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, ...form }),
      retries: 1,
    }).catch(reauthOnInvalidGrant)
  }

  protected toTokenSet(t: GoogleTokenResponse): TokenSet {
    return {
      accessToken: t.access_token,
      refreshToken: t.refresh_token,
      expiresAt: t.expires_in ? new Date(this.deps.clock.nowMs() + t.expires_in * 1000) : undefined,
      scopes: t.scope ? t.scope.split(' ').filter(Boolean) : this.scopes,
    }
  }

  /** Profiles readable with a fresh access token (YouTube: the channels of the consenting identity). */
  protected abstract profilesFor(accessToken: string): Promise<ProviderProfile[]>

  async exchange(a: { code: string; codeVerifier?: string; redirectUri: string }): Promise<TokenSet & { profiles: ProviderProfile[] }> {
    const t = await this.tokenRequest({ code: a.code, grant_type: 'authorization_code', redirect_uri: a.redirectUri, ...(a.codeVerifier ? { code_verifier: a.codeVerifier } : {}) })
    const tokens = this.toTokenSet(t)
    return { ...tokens, profiles: await this.profilesFor(tokens.accessToken) }
  }

  async refresh(refreshToken: string): Promise<TokenSet> {
    const t = await this.tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' })
    // Google keeps the refresh token; TokenService keeps the stored one when none comes back.
    return this.toTokenSet(t)
  }

  async revoke(token: string): Promise<void> {
    await http(REVOKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }) }).catch((e: unknown) => {
      // Already revoked / expired tokens answer 400 invalid_token — nothing left to revoke.
      if (e instanceof ProviderError && e.providerStatus === 400) return
      throw e
    })
  }
}

/**
 * Google Drive (DESIGN §6.4): `drive` + `openid email`. The Drive package reads the Google account through
 * `DriveProvider.about()`, so the exchange returns no profiles.
 */
export class GoogleDriveOAuthProvider extends GoogleOAuthBase {
  readonly id = 'google-drive' as const
  protected readonly scopes = DRIVE_SCOPES

  protected async profilesFor(): Promise<ProviderProfile[]> {
    return []
  }
}
