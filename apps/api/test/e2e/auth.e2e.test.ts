import { ApiErrorBodySchema } from '@smm/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { OAUTH_BIND_COOKIE, OAuthStateService, sha256Hex } from '../../src/auth/oauth-state.service.js'
import { bootE2E, type E2E } from '../helpers/app.js'
import { sessionCookieFrom, TestClient } from '../helpers/auth.js'

let e2e: E2E
beforeAll(async () => {
  e2e = await bootE2E()
})
afterAll(async () => {
  await e2e?.close()
})

const expectError = (res: { status: number; body: unknown }, status: number, code: string) => {
  expect(res.status).toBe(status)
  const body = ApiErrorBodySchema.parse(res.body)
  expect(body.error.code).toBe(code)
  expect(body.error.message.length).toBeGreaterThan(0)
  return body.error
}

describe('health', () => {
  it('is public and reports db, redis, mode and clock', async () => {
    const res = await e2e.anon.get('/api/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, db: true, redis: true, providerMode: 'sandbox', clock: { now: '2025-11-21T15:40:00.000Z', mode: 'fixed' } })
  })
})

describe('sessions', () => {
  it('rejects requests without a session (autologin is off in tests)', async () => {
    const err = expectError(await e2e.anon.get('/api/session'), 401, 'UNAUTHENTICATED')
    expect(err.message).toBe('Sign in to continue.')
  })

  it('dev-login sets an HttpOnly SameSite=Lax cookie that authenticates', async () => {
    const res = await e2e.anon.post('/api/auth/dev-login', {})
    expect(res.status).toBe(204)
    const raw = ([] as string[]).concat(res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('relay_session='))!
    expect(raw).toMatch(/HttpOnly/i)
    expect(raw).toMatch(/SameSite=Lax/i)
    expect(raw).toMatch(/Path=\//)
    expect(raw).toMatch(/Max-Age=2592000/)
    expect(raw).not.toMatch(/Secure/)
    const client = new TestClient(e2e.app.getHttpServer(), sessionCookieFrom(res))
    const me = await client.get('/api/session')
    expect(me.status).toBe(200)
    expect(me.body.user.id).toBe('usr_maya')
  })

  it('stores only sha256(token)', async () => {
    const client = await e2e.login('usr_sam')
    const token = client.cookie!.split('=')[1]!
    expect(await e2e.prisma.authSession.findUnique({ where: { id: token } })).toBeNull()
    expect(await e2e.prisma.authSession.findUnique({ where: { id: sha256Hex(token) } })).not.toBeNull()
  })

  it('dev-login as another member, unknown user → 404, removed member → 404', async () => {
    const lena = await e2e.login('usr_lena')
    expect((await lena.get('/api/session')).body.role).toBe('editor')
    expectError(await e2e.anon.post('/api/auth/dev-login', { userId: 'usr_nobody' }), 404, 'NOT_FOUND')
    expectError(await e2e.anon.post('/api/auth/dev-login', { userId: 'usr_daniel' }), 404, 'NOT_FOUND')
    expectError(await e2e.anon.post('/api/auth/dev-login', { userId: 'bad id!' }), 400, 'VALIDATION_FAILED')
  })

  it('GET dev-login redirects to a same-origin path only', async () => {
    const ok = await e2e.anon.get('/api/auth/dev-login?redirect=%2Fmonitoring%3Fstatus%3Dfailed')
    expect(ok.status).toBe(302)
    expect(ok.headers.location).toBe('http://localhost:5173/monitoring?status=failed')
    expect(sessionCookieFrom(ok)).toBeDefined()
    expectError(await e2e.anon.get('/api/auth/dev-login?redirect=%2F%2Fevil.example'), 400, 'VALIDATION_FAILED')
    expectError(await e2e.anon.get('/api/auth/dev-login?redirect=https%3A%2F%2Fevil.example'), 400, 'VALIDATION_FAILED')
  })

  it('logout deletes the session and clears the cookie', async () => {
    const client = await e2e.login()
    const res = await client.post('/api/auth/logout')
    expect(res.status).toBe(204)
    expect(String(res.headers['set-cookie'])).toMatch(/relay_session=;/)
    expectError(await client.get('/api/session'), 401, 'UNAUTHENTICATED')
  })

  it('expired sessions are rejected and deleted; tampered cookies are rejected', async () => {
    const client = await e2e.login()
    const id = sha256Hex(client.cookie!.split('=')[1]!)
    await e2e.prisma.authSession.update({ where: { id }, data: { expiresAt: new Date('2025-11-21T15:39:00Z') } })
    expectError(await client.get('/api/session'), 401, 'UNAUTHENTICATED')
    expect(await e2e.prisma.authSession.findUnique({ where: { id } })).toBeNull()
    const forged = new TestClient(e2e.app.getHttpServer(), 'relay_session=not-a-real-token')
    expectError(await forged.get('/api/session'), 401, 'UNAUTHENTICATED')
  })

  it('a member removed after login loses access', async () => {
    const client = await e2e.login('usr_jonas')
    await e2e.prisma.membership.updateMany({ where: { userId: 'usr_jonas' }, data: { removedAt: new Date('2025-11-21T15:00:00Z') } })
    expectError(await client.get('/api/session'), 401, 'UNAUTHENTICATED')
    await e2e.prisma.membership.updateMany({ where: { userId: 'usr_jonas' }, data: { removedAt: null } })
  })
})

describe('sliding expiry', () => {
  it('a request after 5+ minutes extends the session and re-issues the cookie', async () => {
    const client = await e2e.login('usr_sam')
    const id = sha256Hex(client.cookie!.split('=')[1]!)
    expect(sessionCookieFrom(await client.get('/api/session'))).toBeUndefined()
    await e2e.prisma.authSession.update({ where: { id }, data: { lastSeenAt: new Date('2025-11-21T15:30:00Z'), expiresAt: new Date('2025-11-25T00:00:00Z') } })
    const res = await client.get('/api/session')
    expect(sessionCookieFrom(res)).toBe(client.cookie)
    const row = await e2e.prisma.authSession.findUniqueOrThrow({ where: { id } })
    expect(row.lastSeenAt.toISOString()).toBe('2025-11-21T15:40:00.000Z')
    expect(row.expiresAt.toISOString()).toBe('2025-12-21T15:40:00.000Z')
  })
})

describe('OAuth state binding (login CSRF / connect hijack)', () => {
  const fakeHttp = (cookie?: string) => {
    const set: Record<string, string> = {}
    const req = { cookies: cookie ? { [OAUTH_BIND_COOKIE]: cookie } : {} } as never
    const res = { cookie: (name: string, value: string) => (set[name] = value) } as never
    return { req, res, set }
  }

  it('a bound state is only consumable from the browser that started it, once', async () => {
    const states = e2e.get(OAuthStateService)
    const start = fakeHttp()
    const state = await states.create({ purpose: 'signin', payload: { redirect: '/' } }, start)
    const nonce = start.set[OAUTH_BIND_COOKIE]!
    expect(nonce).toBeDefined()
    expect(await states.consume(state.id, 'signin')).toBeNull()
    expect(await states.consume(state.id, 'signin', { req: fakeHttp('someone-else').req })).toBeNull()
    expect(await states.consume(state.id, 'account_connect', { req: fakeHttp(nonce).req })).toBeNull()
    expect((await states.consume(state.id, 'signin', { req: fakeHttp(nonce).req }))?.id).toBe(state.id)
    expect(await states.consume(state.id, 'signin', { req: fakeHttp(nonce).req })).toBeNull()
  })

  it('concurrent flows in one browser reuse the same nonce; user-bound states check the session user', async () => {
    const states = e2e.get(OAuthStateService)
    const first = fakeHttp()
    await states.create({ purpose: 'account_connect', userId: 'usr_maya' }, first)
    const nonce = first.set[OAUTH_BIND_COOKIE]!
    const second = fakeHttp(nonce)
    const s2 = await states.create({ purpose: 'account_connect', userId: 'usr_maya' }, second)
    expect(second.set[OAUTH_BIND_COOKIE]).toBe(nonce)
    expect(await states.consume(s2.id, 'account_connect', { req: second.req, sessionUserId: 'usr_sam' })).toBeNull()
    expect((await states.consume(s2.id, 'account_connect', { req: second.req, sessionUserId: 'usr_maya' }))?.id).toBe(s2.id)
  })

  it('expired states are rejected', async () => {
    const states = e2e.get(OAuthStateService)
    const s = await states.create({ purpose: 'drive', expiresAt: new Date('2025-11-21T15:00:00Z') })
    expect(await states.consume(s.id, 'drive')).toBeNull()
  })
})

describe('CSRF origin check', () => {
  it('blocks mutations without an allowed Origin/Referer', async () => {
    const client = await e2e.login()
    const server = e2e.app.getHttpServer()
    const { default: request } = await import('supertest')
    const none = await request(server).post('/api/auth/logout').set('Cookie', client.cookie!)
    expectError(none, 403, 'FORBIDDEN')
    const evil = await request(server).post('/api/auth/logout').set('Cookie', client.cookie!).set('Origin', 'https://evil.example')
    expectError(evil, 403, 'FORBIDDEN')
    const referer = await request(server).post('/api/auth/logout').set('Cookie', client.cookie!).set('Referer', 'http://localhost:5173/settings')
    expect(referer.status).toBe(204)
  })
})

describe('Google sign-in', () => {
  it('start sends the user back to /sign-in when Google is not configured', async () => {
    const res = await e2e.anon.get('/api/auth/google/start?redirect=%2Fanalytics')
    expect(res.status).toBe(302)
    expect(res.headers.location).toBe('http://localhost:5173/sign-in?error=google_not_configured&redirect=%2Fanalytics')
  })

  it('callback with an unknown state → /sign-in?error=invalid_state', async () => {
    const res = await e2e.anon.get('/api/auth/google/callback?code=abc&state=AAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    expect(res.status).toBe(302)
    expect(res.headers.location).toBe('http://localhost:5173/sign-in?error=invalid_state')
  })
})

describe('roles and sandbox-only routes', () => {
  it('viewer gets 403 on admin-only dev routes; editor too', async () => {
    const jonas = await e2e.login('usr_jonas')
    expectError(await jonas.post('/api/dev/reseed'), 403, 'FORBIDDEN')
    expectError(await jonas.patch('/api/dev/scenario', { uploadMbps: 1 }), 403, 'FORBIDDEN')
    const lena = await e2e.login('usr_lena')
    expectError(await lena.post('/api/dev/reseed'), 403, 'FORBIDDEN')
  })

  it('unknown routes → 404 in the standard error shape', async () => {
    const client = await e2e.login()
    const err = expectError(await client.get('/api/does-not-exist'), 404, 'NOT_FOUND')
    expect(err.message).toBe('Not found.')
  })
})
