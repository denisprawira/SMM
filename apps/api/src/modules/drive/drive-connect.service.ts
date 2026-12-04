import { Inject, Injectable, Logger } from '@nestjs/common'
import { DRIVE_CONNECTED_MESSAGE, type DriveConnectResult } from '@smm/shared/drive'
import type { Request, Response } from 'express'
import { pkcePair, OAuthStateService } from '../../auth/oauth-state.service.js'
import { AuthService } from '../../auth/auth.service.js'
import { SessionGuard } from '../../auth/session.guard.js'
import type { RequestContext } from '../../common/request-context.js'
import { AppConfig } from '../../config/env.js'
import { DRIVE_PROVIDER, OAUTH_PROVIDERS, type DriveProvider, type OAuthProvider, type RegistryOAuthProviderId } from '../../providers/provider.types.js'
import { driveProviderError, DriveService } from './drive.service.js'

export const DRIVE_CALLBACK_PATH = '/api/drive/oauth/callback'
const DRIVE_PAGE = '/settings/integrations/drive'

type Http = { req: Request; res: Response }

/**
 * Google Drive consent (#19, #20). Sandbox: the OAuth provider has no consent screen (`authorizeUrl` → null), so the
 * connect completes inside the request. Live: a PKCE + browser-bound (`relay_oauth` cookie, REVIEW F6) state, the
 * Google URL for the popup, and a public callback that only accepts the browser *and* the signed-in user who started.
 */
@Injectable()
export class DriveConnectService {
  private readonly logger = new Logger(DriveConnectService.name)

  constructor(
    private readonly drive: DriveService,
    private readonly states: OAuthStateService,
    private readonly sessions: SessionGuard,
    private readonly auth: AuthService,
    private readonly cfg: AppConfig,
    @Inject(DRIVE_PROVIDER) private readonly provider: DriveProvider,
    @Inject(OAUTH_PROVIDERS) private readonly oauth: Record<RegistryOAuthProviderId, OAuthProvider>,
  ) {}

  /** #19 */
  async start(ctx: RequestContext, body: { popup?: boolean }, http: Http): Promise<DriveConnectResult> {
    const { verifier, challenge } = pkcePair()
    const state = await this.states.create(
      { purpose: 'drive', workspaceId: ctx.workspaceId, userId: ctx.userId, codeVerifier: verifier, payload: { popup: body.popup ?? true } },
      http,
    )
    const authorizeUrl = this.oauth['google-drive'].authorizeUrl({ state: state.id, codeChallenge: challenge, redirectUri: this.cfg.publicUrl(DRIVE_CALLBACK_PATH) })
    if (authorizeUrl) return { authorizeUrl, state: null }
    // Sandbox: no consent screen — finish now with the sandbox identity.
    await this.states.invalidate({ id: state.id })
    await this.drive.completeConnect(ctx, await this.drive.sandboxGrant(ctx))
    return { authorizeUrl: null, state: await this.drive.state(ctx) }
  }

  /** #20 — Google redirects here; answers the popup (postMessage + close) or redirects to the Drive page. */
  async callback(q: Record<string, string | undefined>, http: Http) {
    const token = this.auth.tokenFrom(http.req)
    const session = token ? await this.sessions.resolve(token) : null
    const state = q.state ? await this.states.consume(q.state, 'drive', { req: http.req, sessionUserId: session?.userId ?? null }) : null
    const popup = (state?.payload as { popup?: unknown } | null)?.popup !== false
    if (!state || !state.workspaceId || !state.userId || !session || session.workspaceId !== state.workspaceId) return this.finish(http.res, popup, false, 'invalid_state')
    if (q.error || !q.code) return this.finish(http.res, popup, false, 'denied')
    try {
      const tokens = await this.oauth['google-drive'].exchange({ code: q.code, codeVerifier: state.codeVerifier ?? undefined, redirectUri: this.cfg.publicUrl(DRIVE_CALLBACK_PATH) })
      const about = await this.provider.about({ workspaceId: state.workspaceId, connectionId: '', accessToken: async () => tokens.accessToken })
      await this.drive.completeConnect(
        { workspaceId: state.workspaceId, userId: state.userId },
        { email: about.email, sub: about.sub, tokens, scope: tokens.scopes.join(' ') || undefined },
      )
    } catch (e) {
      this.logger.warn(`Drive connect failed: ${driveProviderError(e).message}`)
      return this.finish(http.res, popup, false, 'failed')
    }
    return this.finish(http.res, popup, true)
  }

  private finish(res: Response, popup: boolean, ok: boolean, error?: string) {
    if (!popup) return res.redirect(302, this.cfg.publicUrl(ok ? DRIVE_PAGE : `${DRIVE_PAGE}?drive_error=${error}`))
    const origin = new URL(this.cfg.env.PUBLIC_URL).origin
    const message = JSON.stringify({ type: DRIVE_CONNECTED_MESSAGE, ok, ...(error ? { error } : {}) }).replace(/</g, '\\u003c')
    res
      .status(200)
      .type('html')
      .set('Cache-Control', 'no-store')
      .send(
        `<!doctype html><meta charset="utf-8"><title>Google Drive</title><p>${ok ? 'Google Drive connected. You can close this window.' : 'Google Drive was not connected. You can close this window.'}</p>` +
          `<script>try{window.opener&&window.opener.postMessage(${message},${JSON.stringify(origin)})}finally{window.close()}</script>`,
      )
  }
}
