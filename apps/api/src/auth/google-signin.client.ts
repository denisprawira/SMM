import { Injectable } from '@nestjs/common'
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library'
import { AppConfig } from '../config/env.js'

export type GoogleIdentity = { sub: string; email: string; emailVerified: boolean; name: string }

/** Google sign-in (OpenID Connect, PKCE S256) with `google-auth-library` — no passport, no express-session. */
@Injectable()
export class GoogleSigninClient {
  constructor(private readonly cfg: AppConfig) {}

  get configured() {
    return !!(this.cfg.env.GOOGLE_CLIENT_ID && this.cfg.env.GOOGLE_CLIENT_SECRET)
  }

  get redirectUri() {
    return this.cfg.publicUrl('/api/auth/google/callback')
  }

  private client() {
    return new OAuth2Client({ clientId: this.cfg.env.GOOGLE_CLIENT_ID, clientSecret: this.cfg.env.GOOGLE_CLIENT_SECRET, redirectUri: this.redirectUri })
  }

  authorizeUrl(state: string, codeChallenge: string) {
    return this.client().generateAuthUrl({
      scope: ['openid', 'email', 'profile'],
      state,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
      prompt: 'select_account',
      access_type: 'online',
    })
  }

  /** Exchange the code and verify the id_token (audience = our client id). */
  async exchange(code: string, codeVerifier: string): Promise<GoogleIdentity> {
    const client = this.client()
    const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: this.redirectUri })
    if (!tokens.id_token) throw new Error('Google returned no id_token')
    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: this.cfg.env.GOOGLE_CLIENT_ID! })
    const p = ticket.getPayload()
    if (!p?.sub || !p.email) throw new Error('Google id_token has no subject or email')
    return { sub: p.sub, email: p.email.toLowerCase(), emailVerified: !!p.email_verified, name: p.name ?? p.email.split('@')[0]! }
  }
}
