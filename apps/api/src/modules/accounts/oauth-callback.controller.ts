import { randomBytes } from 'node:crypto'
import { Controller, Get, Query, Req, Res } from '@nestjs/common'
import { PlatformSchema, type Platform } from '@smm/shared'
import { OAUTH_POPUP_MESSAGE_TYPE, type OAuthPopupMessage } from '@smm/shared/accounts'
import type { Request, Response } from 'express'
import { AuthService } from '../../auth/auth.service.js'
import { SessionGuard } from '../../auth/session.guard.js'
import { Public } from '../../common/public.decorator.js'
import { ZParam } from '../../common/zod.decorators.js'
import { AppConfig } from '../../config/env.js'
import { AccountConnectionsService } from './account-connections.service.js'

/** JSON for an inline <script>: `<` escaped so no value can close the tag. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/[\u2028]/g, '\\u2028').replace(/[\u2029]/g, '\\u2029')

/**
 * #29 `GET /api/oauth/:platform/callback` — where TikTok, Meta (Instagram + Facebook) and Google (YouTube) send the
 * consent popup back (DESIGN §6.5). Completes the flow, then answers with a tiny page that posts
 * `{ type: 'relay:oauth', ok, reason }` to the app and closes; opened outside a popup it goes to /accounts.
 * The page waits briefly before closing so the app can reuse the window for the next consent ("Reconnect all"
 * across platforms runs one consent after another in the same popup).
 */
@Controller('oauth')
export class OAuthCallbackController {
  constructor(
    private readonly connections: AccountConnectionsService,
    private readonly auth: AuthService,
    private readonly sessions: SessionGuard,
    private readonly cfg: AppConfig,
  ) {}

  @Public()
  @Get(':platform/callback')
  async callback(@ZParam('platform', PlatformSchema) platform: Platform, @Query() q: Record<string, unknown>, @Req() req: Request, @Res() res: Response) {
    const str = (v: unknown) => (typeof v === 'string' && v.length <= 4096 ? v : undefined)
    const token = this.auth.tokenFrom(req)
    const session = token ? await this.sessions.resolve(token) : null
    const outcome = await this.connections.completeCallback(platform, { code: str(q.code), state: str(q.state), error: str(q.error) }, req, session?.userId ?? null)
    const message: OAuthPopupMessage = { type: OAUTH_POPUP_MESSAGE_TYPE, ok: outcome.ok, reason: outcome.reason }
    const origin = new URL(this.cfg.env.PUBLIC_URL).origin
    const nonce = randomBytes(16).toString('base64')
    const title = outcome.ok ? 'Account connected' : 'Couldn’t connect the account'
    res
      .status(200)
      .set({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`,
      })
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relay</title></head>` +
          `<body style="font:14px system-ui,sans-serif;color:#444;display:grid;place-items:center;height:100vh;margin:0"><p>${title}. You can close this window.</p>` +
          `<script nonce="${nonce}">(function(){var m=${scriptJson(message)};var o=${scriptJson(origin)};` +
          `if(window.opener&&!window.opener.closed){try{window.opener.postMessage(m,o)}catch(e){}setTimeout(function(){window.close()},1500)}` +
          `else{window.location.replace('/accounts')}})()</script></body></html>`,
      )
  }
}
