import { afterEach, describe, expect, it, vi } from 'vitest'
import { pkcePair, sha256Hex } from '../../auth/oauth-state.service.js'
import { GoogleDriveOAuthProvider } from '../../providers/live/google/oauth.live.js'
import { MetaOAuthProvider, unpackMetaRefresh } from '../../providers/live/meta/oauth.live.js'
import { TikTokOAuthProvider } from '../../providers/live/tiktok/oauth.live.js'
import { YouTubeOAuthProvider } from '../../providers/live/youtube/oauth.live.js'
import type { ProviderDeps } from '../../providers/provider.types.js'

/**
 * Live OAuth adapters (DESIGN §6.4) against a stubbed `fetch`: consent URLs, code exchange → profiles + tokens,
 * refresh failures → ERR_REAUTH_REQUIRED, revoke. No network.
 */

const NOW = Date.parse('2025-11-21T15:40:00.000Z')
const deps = {
  cfg: {
    env: {
      GOOGLE_CLIENT_ID: 'gid',
      GOOGLE_CLIENT_SECRET: 'gsecret',
      TIKTOK_CLIENT_KEY: 'tkey',
      TIKTOK_CLIENT_SECRET: 'tsecret',
      META_APP_ID: 'mid',
      META_APP_SECRET: 'msecret',
      META_GRAPH_VERSION: 'v24.0',
    },
  },
  clock: { nowMs: () => NOW, now: () => new Date(NOW) },
} as unknown as ProviderDeps

type Call = { url: URL; method: string; body: string }
/** Route stubbed responses by "METHOD host/path"; records every call. */
function stubFetch(routes: Record<string, (call: Call) => { status?: number; json: unknown }>) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      const call = { url, method: init.method ?? 'GET', body: init.body ? String(init.body) : '' }
      calls.push(call)
      const key = `${call.method} ${url.host}${url.pathname}`
      const route = routes[key]
      if (!route) return new Response(JSON.stringify({ error: `no route ${key}` }), { status: 404 })
      const r = route(call)
      return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('consent URLs', () => {
  const redirectUri = 'http://localhost:5173/api/oauth/youtube/callback'

  it('Google (YouTube): offline access, consent, PKCE S256, YouTube scopes', () => {
    const url = new URL(new YouTubeOAuthProvider(deps).authorizeUrl({ state: 'st', codeChallenge: 'ch', redirectUri }))
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'gid',
      redirect_uri: redirectUri,
      response_type: 'code',
      state: 'st',
      access_type: 'offline',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
    })
    expect(url.searchParams.get('scope')!.split(' ')).toEqual([
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.force-ssl',
      'https://www.googleapis.com/auth/youtube.readonly',
      'https://www.googleapis.com/auth/yt-analytics.readonly',
    ])
    expect(new URL(new GoogleDriveOAuthProvider(deps).authorizeUrl({ state: 'st', redirectUri })).searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/drive.readonly')
  })

  it('TikTok: client_key and comma-separated scopes', () => {
    const url = new URL(new TikTokOAuthProvider(deps).authorizeUrl({ state: 'st', redirectUri }))
    expect(url.origin + url.pathname).toBe('https://www.tiktok.com/v2/auth/authorize/')
    expect(url.searchParams.get('client_key')).toBe('tkey')
    expect(url.searchParams.get('scope')).toBe('user.info.basic,user.info.profile,user.info.stats,video.publish,video.upload,video.list')
  })

  it('TikTok: PKCE S256 with the challenge hex-encoded, as TikTok checks it', () => {
    const { verifier, challenge } = pkcePair()
    const url = new URL(new TikTokOAuthProvider(deps).authorizeUrl({ state: 'st', codeChallenge: challenge, redirectUri }))
    expect(url.searchParams.get('code_challenge')).toBe(sha256Hex(verifier))
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('Meta: versioned dialog; a reconnect re-requests declined permissions', () => {
    const meta = new MetaOAuthProvider(deps)
    const url = new URL(meta.authorizeUrl({ state: 'st', redirectUri }))
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v24.0/dialog/oauth')
    expect(url.searchParams.get('client_id')).toBe('mid')
    expect(url.searchParams.get('scope')).toContain('instagram_content_publish')
    expect(url.searchParams.get('auth_type')).toBeNull()
    expect(new URL(meta.authorizeUrl({ state: 'st', redirectUri, reauth: true })).searchParams.get('auth_type')).toBe('rerequest')
  })
})

describe('TikTok exchange / refresh / revoke', () => {
  const token = (over: Record<string, unknown> = {}) => ({
    json: { access_token: 'act.1', refresh_token: 'rft.1', expires_in: 86_400, open_id: 'oid', scope: 'user.info.basic,video.publish', ...over },
  })

  it('exchanges the code and reads the user', async () => {
    const calls = stubFetch({
      'POST open.tiktokapis.com/v2/oauth/token/': () => token(),
      'GET open.tiktokapis.com/v2/user/info/': () => ({ json: { data: { user: { open_id: 'oid', display_name: 'Northwind Shop', username: 'northwind.shop', follower_count: 12_400 } }, error: { code: 'ok' } } }),
    })
    const r = await new TikTokOAuthProvider(deps).exchange({ code: 'c0de', codeVerifier: 'v3rifier', redirectUri: 'http://x/cb' })
    expect(r).toMatchObject({ accessToken: 'act.1', refreshToken: 'rft.1', scopes: ['user.info.basic', 'video.publish'] })
    expect(r.expiresAt!.getTime()).toBe(NOW + 86_400_000)
    expect(r.profiles).toEqual([expect.objectContaining({ externalId: 'oid', name: 'Northwind Shop', handle: '@northwind.shop', audienceCount: 12_400 })])
    expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toMatchObject({ client_key: 'tkey', client_secret: 'tsecret', code: 'c0de', grant_type: 'authorization_code', code_verifier: 'v3rifier' })
  })

  it('a refused refresh token means the user must sign in again', async () => {
    stubFetch({ 'POST open.tiktokapis.com/v2/oauth/token/': () => ({ json: { error: 'invalid_grant', error_description: 'Refresh token is invalid or expired' } }) })
    await expect(new TikTokOAuthProvider(deps).refresh('rft.old')).rejects.toMatchObject({ code: 'ERR_REAUTH_REQUIRED' })
  })

  it('revoke trades a refresh token for an access token first', async () => {
    const calls = stubFetch({
      'POST open.tiktokapis.com/v2/oauth/token/': () => token({ access_token: 'act.2' }),
      'POST open.tiktokapis.com/v2/oauth/revoke/': () => ({ json: {} }),
    })
    await new TikTokOAuthProvider(deps).revoke('rft.1')
    expect(calls.map((c) => c.url.pathname)).toEqual(['/v2/oauth/token/', '/v2/oauth/revoke/'])
    expect(new URLSearchParams(calls[1]!.body).get('token')).toBe('act.2')
  })
})

describe('Meta exchange', () => {
  it('one consent → every Page and its Instagram account, each with its own Page token', async () => {
    const graph = 'graph.facebook.com/v24.0'
    stubFetch({
      [`GET ${graph}/oauth/access_token`]: (c) => ({ json: c.url.searchParams.get('grant_type') === 'fb_exchange_token' ? { access_token: 'EAAlong', expires_in: 5_184_000 } : { access_token: 'EAAshort' } }),
      [`GET ${graph}/me`]: () => ({ json: { id: 'u1', name: 'Maya' } }),
      [`GET ${graph}/me/accounts`]: () => ({
        json: {
          data: [
            { id: '42', name: 'Northwind Outlet', username: 'northwindoutlet', followers_count: 8_900, access_token: 'EAApage42', instagram_business_account: { id: '17', username: 'northwind.shop', name: 'Northwind Shop', followers_count: 24_100 } },
            { id: '43', name: 'No token page' },
          ],
        },
      }),
      [`GET ${graph}/me/permissions`]: () => ({ json: { data: [{ permission: 'pages_manage_posts', status: 'granted' }, { permission: 'instagram_basic', status: 'declined' }] } }),
    })
    const r = await new MetaOAuthProvider(deps).exchange({ code: 'c0de', redirectUri: 'http://x/cb' })
    expect(r.accessToken).toBe('EAAlong')
    expect(r.expiresAt!.getTime()).toBe(NOW + 5_184_000_000)
    expect(r.profiles.map((p) => [p.meta?.platform, p.externalId, p.handle])).toEqual([
      ['facebook', '42', 'facebook.com/northwindoutlet'],
      ['instagram', '17', '@northwind.shop'],
    ])
    const tokens = (r.profiles[1] as { tokens?: { accessToken: string; refreshToken?: string; scopes: string[] } }).tokens!
    expect(tokens.accessToken).toBe('EAApage42')
    expect(tokens.scopes).toEqual(['pages_manage_posts'])
    expect(unpackMetaRefresh(tokens.refreshToken!)).toEqual({ pageId: '42', userToken: 'EAAlong' })
  })

  it('an expired user token cannot be renewed (Graph 190 → reauth)', async () => {
    stubFetch({ 'GET graph.facebook.com/v24.0/oauth/access_token': () => ({ status: 400, json: { error: { message: 'Session has expired', type: 'OAuthException', code: 190 } } }) })
    await expect(new MetaOAuthProvider(deps).refresh('EAAold')).rejects.toMatchObject({ code: 'ERR_REAUTH_REQUIRED' })
  })
})

describe('Google', () => {
  it('invalid_grant on refresh → reauth; revoking an already revoked token is fine', async () => {
    stubFetch({
      'POST oauth2.googleapis.com/token': () => ({ status: 400, json: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } }),
      'POST oauth2.googleapis.com/revoke': () => ({ status: 400, json: { error: 'invalid_token' } }),
    })
    const google = new YouTubeOAuthProvider(deps)
    await expect(google.refresh('1//old')).rejects.toMatchObject({ code: 'ERR_REAUTH_REQUIRED' })
    await expect(google.revoke('1//old')).resolves.toBeUndefined()
  })
})
