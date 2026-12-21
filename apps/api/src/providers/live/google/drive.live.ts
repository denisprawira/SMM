import { Readable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { ProviderError } from '../../provider-errors.js'
import type { DriveCreds, DriveItem, DriveProvider, ProviderDeps } from '../../provider.types.js'
import { http, httpJson } from '../http.js'

const API = 'https://www.googleapis.com/drive/v3'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const FILE_FIELDS =
  'id,name,mimeType,size,modifiedTime,lastModifyingUser(displayName),starred,sharedWithMeTime,parents,thumbnailLink,webViewLink,trashed,' +
  'videoMediaMetadata(width,height,durationMillis),imageMediaMetadata(width,height)'
const ALL_DRIVES = { supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' }
/** Parent recorded for "Shared with me" media (a view id, never a folder of the index). */
const SHARED_PARENT = 'shared'

type ApiFile = {
  id: string
  name: string
  mimeType: string
  size?: string
  modifiedTime?: string
  lastModifyingUser?: { displayName?: string }
  starred?: boolean
  sharedWithMeTime?: string
  parents?: string[]
  thumbnailLink?: string
  webViewLink?: string
  trashed?: boolean
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string }
  imageMediaMetadata?: { width?: number; height?: number }
}
type FileList = { files?: ApiFile[]; nextPageToken?: string }
type ChangeList = { changes?: { fileId: string; removed?: boolean; file?: ApiFile }[]; nextPageToken?: string; newStartPageToken?: string }

const isMedia = (mime: string) => mime.startsWith('video/') || mime.startsWith('image/')

/**
 * Live Google Drive (Drive API v3 over `fetch`, DESIGN §6.4): `about`, a breadth-first walk of a folder (folders +
 * video/image files), the Changes API for increments, metadata, and byte streams with `Range` — bytes go straight from
 * Drive to the caller's stream, never to disk. With the full `drive` scope it also renames, trashes and creates folders.
 *
 * Operations notes (REVIEW W3-4):
 * - `https://www.googleapis.com/auth/drive` (like `drive.readonly`) is a Google **restricted** scope: a public app needs OAuth
 *   verification plus an annual CASA security assessment. Until then the OAuth app stays in "Testing" (≤ 100 test
 *   users) and Google expires its refresh tokens after **7 days**, so Drive shows "reconnect" weekly. The alternative
 *   with no assessment is `drive.file` + the Google Picker (per-file grants), which changes the Library UX.
 * - Drive does not report codecs; live files have `codecs` null and the UI shows just the container.
 * - The walk of My Drive is a full listing (1000 items per page); the 15-minute job then follows the Changes API.
 */
export class LiveDriveProvider implements DriveProvider {
  constructor(protected readonly deps: ProviderDeps) {}

  private async headers(c: DriveCreds, extra: Record<string, string> = {}) {
    return { Authorization: `Bearer ${await c.accessToken()}`, ...extra }
  }

  private url(path: string, params: Record<string, string>) {
    return `${API}${path}?${new URLSearchParams(params).toString()}`
  }

  async about(c: DriveCreds) {
    const r = await httpJson<{ user?: { emailAddress?: string; permissionId?: string }; storageQuota?: { limit?: string; usage?: string } }>(
      this.url('/about', { fields: 'user(emailAddress,permissionId),storageQuota(limit,usage)' }),
      { headers: await this.headers(c), retries: 2 },
    )
    return {
      email: r.user?.emailAddress ?? '',
      sub: r.user?.permissionId ?? '',
      usageBytes: BigInt(r.storageQuota?.usage ?? '0'),
      // No limit = unlimited (Workspace pooled storage): report usage as the limit so the bar is full, not divided by 0.
      limitBytes: BigInt(r.storageQuota?.limit ?? r.storageQuota?.usage ?? '0'),
    }
  }

  /** Breadth-first: every folder below `rootFolderId` and the video/image files in them (parent = the listed folder). */
  async *walk(c: DriveCreds, rootFolderId: string): AsyncIterable<DriveItem> {
    const queue = [rootFolderId]
    const seen = new Set(queue)
    while (queue.length) {
      const folderId = queue.shift()!
      let pageToken: string | undefined
      do {
        const page = await httpJson<FileList>(
          this.url('/files', {
            q: `'${folderId.replace(/'/g, "\\'")}' in parents and trashed=false`,
            fields: `nextPageToken,files(${FILE_FIELDS})`,
            pageSize: '1000',
            ...ALL_DRIVES,
            ...(pageToken ? { pageToken } : {}),
          }),
          { headers: await this.headers(c), retries: 2 },
        )
        for (const f of page.files ?? []) {
          if (f.mimeType === FOLDER_MIME) {
            if (seen.has(f.id)) continue
            seen.add(f.id)
            queue.push(f.id)
            yield this.item(f, folderId)
          } else if (isMedia(f.mimeType)) {
            yield this.item(f, folderId)
          }
        }
        pageToken = page.nextPageToken
      } while (pageToken)
    }
    // The Shared-with-me view lives outside My Drive: index those media too when walking the whole Drive.
    if (rootFolderId === 'root') yield* this.sharedWithMe(c)
  }

  private async *sharedWithMe(c: DriveCreds): AsyncIterable<DriveItem> {
    let pageToken: string | undefined
    do {
      const page = await httpJson<FileList>(
        this.url('/files', { q: 'sharedWithMe=true and trashed=false', fields: `nextPageToken,files(${FILE_FIELDS})`, pageSize: '1000', ...ALL_DRIVES, ...(pageToken ? { pageToken } : {}) }),
        { headers: await this.headers(c), retries: 2 },
      )
      // Their Drive parents are not ours to list: file them under the virtual `shared` view, so they appear in
      // "Shared with me" only and never inside My Drive or the Library.
      for (const f of page.files ?? []) if (isMedia(f.mimeType)) yield this.item(f, SHARED_PARENT)
      pageToken = page.nextPageToken
    } while (pageToken)
  }

  async changes(c: DriveCreds, pageToken: string) {
    const rootId = await this.rootId(c)
    const items: DriveItem[] = []
    const removed: string[] = []
    let token: string | undefined = pageToken
    let next = pageToken
    while (token) {
      const page: ChangeList = await httpJson<ChangeList>(
        this.url('/changes', { pageToken: token, fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`, pageSize: '1000', ...ALL_DRIVES }),
        { headers: await this.headers(c), retries: 2 },
      )
      for (const ch of page.changes ?? []) {
        if (ch.removed || !ch.file || ch.file.trashed) removed.push(ch.fileId)
        else if (ch.file.mimeType === FOLDER_MIME || isMedia(ch.file.mimeType)) items.push(this.item(ch.file, undefined, rootId))
      }
      if (page.newStartPageToken) next = page.newStartPageToken
      token = page.nextPageToken
    }
    return { items, removed, nextPageToken: next }
  }

  async startPageToken(c: DriveCreds) {
    const r = await httpJson<{ startPageToken: string }>(this.url('/changes/startPageToken', { supportsAllDrives: 'true' }), { headers: await this.headers(c), retries: 2 })
    return r.startPageToken
  }

  async get(c: DriveCreds, fileId: string): Promise<DriveItem | null> {
    try {
      const f = await httpJson<ApiFile>(this.url(`/files/${encodeURIComponent(fileId)}`, { fields: FILE_FIELDS, supportsAllDrives: 'true' }), { headers: await this.headers(c), retries: 1 })
      return f.trashed ? null : this.item(f, undefined, await this.rootId(c))
    } catch (e) {
      if (e instanceof ProviderError && e.providerStatus === 404) return null
      throw e
    }
  }

  async open(c: DriveCreds, fileId: string, range?: { start: number; end?: number }) {
    const meta = await this.get(c, fileId)
    if (!meta) throw new ProviderError('ERR_FILE_MISSING', false, { file: fileId }, 404, `Drive file ${fileId} not found`)
    const res = await http(this.url(`/files/${encodeURIComponent(fileId)}`, { alt: 'media', acknowledgeAbuse: 'false', supportsAllDrives: 'true' }), {
      headers: await this.headers(c, range ? { Range: `bytes=${range.start}-${range.end ?? ''}` } : {}),
      timeoutMs: 6 * 60 * 60_000,
    })
    if (!res.body) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, res.status, 'Drive returned no body')
    return { stream: Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>), sizeBytes: Number(meta.sizeBytes ?? 0n), mimeType: meta.mimeType }
  }

  async openThumbnail(c: DriveCreds, fileId: string, size?: number) {
    const meta = await this.get(c, fileId)
    if (!meta) return null
    if (meta.thumbnailLink) {
      // Drive thumbnail links end in `=s220`; another `=s<px>` returns a sharper rendition of the same image.
      const thumbnailUrl = new URL(size ? meta.thumbnailLink.replace(/=s\d+$/, `=s${size}`) : meta.thumbnailLink)
      if (thumbnailUrl.protocol !== 'https:' || !(thumbnailUrl.hostname === 'drive.google.com' || thumbnailUrl.hostname.endsWith('.googleusercontent.com'))) {
        throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', false, {}, undefined, 'Google Drive returned an unexpected thumbnail URL')
      }
      try {
        const res = await http(thumbnailUrl.toString(), { headers: await this.headers(c, { Accept: 'image/*' }), retries: 1 })
        if (!res.body) return null
        const mimeType = (res.headers.get('content-type') ?? 'image/jpeg').split(';', 1)[0]!
        if (!mimeType.startsWith('image/')) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', false, {}, res.status, 'Google Drive returned a non-image thumbnail')
        return { stream: Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>), mimeType }
      } catch (e) {
        // Images can still be shown from Drive's authenticated media endpoint if the short-lived thumbnail URL expired.
        if (!meta.mimeType.startsWith('image/')) throw e
      }
    }
    if (meta.mimeType.startsWith('image/')) {
      const original = await this.open(c, fileId)
      return { stream: original.stream, mimeType: original.mimeType }
    }
    return null
  }

  async rename(c: DriveCreds, fileId: string, name: string): Promise<DriveItem> {
    const f = await httpJson<ApiFile>(this.url(`/files/${encodeURIComponent(fileId)}`, { fields: FILE_FIELDS, supportsAllDrives: 'true' }), {
      method: 'PATCH',
      headers: await this.headers(c),
      json: { name },
      retries: 1,
    })
    return this.item(f, undefined, await this.rootId(c))
  }

  /** To the Drive trash (restorable there for 30 days), never a permanent delete. */
  async trash(c: DriveCreds, fileId: string): Promise<void> {
    await httpJson<ApiFile>(this.url(`/files/${encodeURIComponent(fileId)}`, { fields: 'id', supportsAllDrives: 'true' }), {
      method: 'PATCH',
      headers: await this.headers(c),
      json: { trashed: true },
      retries: 1,
    })
  }

  async createFolder(c: DriveCreds, parentId: string, name: string): Promise<DriveItem> {
    // Not retried: a create that timed out may still have happened, and a retry would make a second folder.
    const f = await httpJson<ApiFile>(this.url('/files', { fields: FILE_FIELDS, supportsAllDrives: 'true' }), {
      method: 'POST',
      headers: await this.headers(c),
      json: { name, mimeType: FOLDER_MIME, parents: [parentId] },
    })
    return this.item(f, parentId)
  }

  /** The real id of "My Drive" (Changes report it instead of the `root` alias). */
  private rootIds = new Map<string, string>()
  private async rootId(c: DriveCreds) {
    const cached = this.rootIds.get(c.connectionId)
    if (cached) return cached
    const r = await httpJson<{ id: string }>(this.url('/files/root', { fields: 'id' }), { headers: await this.headers(c), retries: 1 })
    if (c.connectionId) this.rootIds.set(c.connectionId, r.id)
    return r.id
  }

  private item(f: ApiFile, listedParent?: string, rootId?: string): DriveItem {
    const v = f.videoMediaMetadata
    const img = f.imageMediaMetadata
    const parents = listedParent ? [listedParent] : (f.parents ?? []).map((p) => (p === rootId ? 'root' : p))
    // A shared file reported without a visible parent (Changes API) must not land in My Drive.
    if (parents.length === 0 && f.sharedWithMeTime) parents.push(SHARED_PARENT)
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      parents,
      ...(f.size ? { sizeBytes: BigInt(f.size) } : {}),
      modifiedAt: f.modifiedTime ? new Date(f.modifiedTime) : new Date(0),
      modifiedByName: f.lastModifyingUser?.displayName ?? '',
      starred: !!f.starred,
      sharedWithMe: !!f.sharedWithMeTime,
      ...((v?.width ?? img?.width) ? { width: v?.width ?? img?.width } : {}),
      ...((v?.height ?? img?.height) ? { height: v?.height ?? img?.height } : {}),
      ...(v?.durationMillis ? { durationSec: Math.round(Number(v.durationMillis) / 1000) } : {}),
      ...(f.thumbnailLink ? { thumbnailLink: f.thumbnailLink } : {}),
      ...(f.webViewLink ? { webViewLink: f.webViewLink } : {}),
      trashed: !!f.trashed,
    }
  }
}
