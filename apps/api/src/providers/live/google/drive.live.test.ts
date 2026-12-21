import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DriveCreds, ProviderDeps } from '../../provider.types.js'
import { LiveDriveProvider } from './drive.live.js'

const creds: DriveCreds = { connectionId: 'dc_1', workspaceId: 'ws_1', accessToken: async () => 'tok' } as DriveCreds
const drive = () => new LiveDriveProvider({} as ProviderDeps)

type Call = { url: URL; method: string; body: unknown; auth: string | null }
/** Answers Drive API calls by path; records method, query and JSON body. */
function mockDrive(routes: Record<string, unknown>) {
  const calls: Call[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: new Headers(init?.headers).get('authorization') })
    const body = routes[url.pathname]
    if (body === undefined) return new Response('{"error":{"code":404}}', { status: 404, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  return calls
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('LiveDriveProvider edits (full drive scope)', () => {
  it('rename: PATCH the name, return the new metadata with My Drive as `root`', async () => {
    const calls = mockDrive({
      '/drive/v3/files/root': { id: 'ROOT_REAL' },
      '/drive/v3/files/f1': { id: 'f1', name: 'final.mp4', mimeType: 'video/mp4', parents: ['ROOT_REAL'], size: '10', modifiedTime: '2026-12-20T01:00:00Z' },
    })
    const item = await drive().rename(creds, 'f1', 'final.mp4')
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.url.pathname).toBe('/drive/v3/files/f1')
    expect(patch.body).toEqual({ name: 'final.mp4' })
    expect(patch.url.searchParams.get('supportsAllDrives')).toBe('true')
    expect(patch.auth).toBe('Bearer tok')
    expect(item).toMatchObject({ id: 'f1', name: 'final.mp4', parents: ['root'], sizeBytes: 10n })
  })

  it('trash: PATCH trashed=true (never a permanent DELETE)', async () => {
    const calls = mockDrive({ '/drive/v3/files/f1': { id: 'f1' } })
    await drive().trash(creds, 'f1')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'PATCH', body: { trashed: true } })
  })

  it('createFolder: POST a folder under the parent, sent once (no retry)', async () => {
    const calls = mockDrive({ '/drive/v3/files': { id: 'new1', name: 'Drafts', mimeType: 'application/vnd.google-apps.folder', parents: ['november'] } })
    const item = await drive().createFolder(creds, 'november', 'Drafts')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', body: { name: 'Drafts', mimeType: 'application/vnd.google-apps.folder', parents: ['november'] } })
    expect(item).toMatchObject({ id: 'new1', name: 'Drafts', parents: ['november'] })
  })
})
