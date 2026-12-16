import type { INestApplication } from '@nestjs/common'
import request from 'supertest'

/** The origin the CSRF guard accepts in e2e (setup-env.ts WEB_ORIGIN). */
export const TEST_ORIGIN = 'http://localhost:5173'
export const SESSION_COOKIE = 'relay_session'

type Server = Parameters<typeof request>[0]

/** `relay_session=<token>` from a response's Set-Cookie, if any. */
export function sessionCookieFrom(res: { headers: Record<string, unknown> }): string | undefined {
  const raw = res.headers['set-cookie']
  const list = Array.isArray(raw) ? (raw as string[]) : typeof raw === 'string' ? [raw] : []
  const hit = list.find((c) => c.startsWith(`${SESSION_COOKIE}=`) && !c.startsWith(`${SESSION_COOKIE}=;`))
  return hit?.split(';')[0]
}

/** supertest wrapper that sends the session cookie and, on mutations, the allowed Origin header. */
export class TestClient {
  constructor(
    private readonly server: Server,
    public cookie?: string,
  ) {}

  private with(t: request.Test, mutate: boolean) {
    if (this.cookie) t.set('Cookie', this.cookie)
    if (mutate) t.set('Origin', TEST_ORIGIN)
    return t
  }

  get(path: string) {
    return this.with(request(this.server).get(path), false)
  }
  post(path: string, body?: string | object) {
    const t = this.with(request(this.server).post(path), true)
    return body === undefined ? t : t.send(body)
  }
  put(path: string, body?: string | object) {
    const t = this.with(request(this.server).put(path), true)
    return body === undefined ? t : t.send(body)
  }
  patch(path: string, body?: string | object) {
    const t = this.with(request(this.server).patch(path), true)
    return body === undefined ? t : t.send(body)
  }
  delete(path: string) {
    return this.with(request(this.server).delete(path), true)
  }
}

export const anonClient = (app: INestApplication) => new TestClient(app.getHttpServer() as Server)

/** Sandbox dev-login → client carrying the new session cookie. */
export async function login(app: INestApplication, userId = 'usr_maya'): Promise<TestClient> {
  const res = await anonClient(app).post('/api/auth/dev-login', { userId })
  if (res.status !== 204) throw new Error(`dev-login as ${userId} failed: ${res.status} ${JSON.stringify(res.body)}`)
  const cookie = sessionCookieFrom(res)
  if (!cookie) throw new Error('dev-login set no session cookie')
  return new TestClient(app.getHttpServer() as Server, cookie)
}
