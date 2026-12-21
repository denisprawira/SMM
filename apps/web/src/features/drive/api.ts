import { DRIVE_CONNECTED_MESSAGE, folderById, folderPath } from '@smm/shared/drive'
import type { DriveConnectResult, DriveFile, DriveFolder, DriveImages, DriveListing, DriveState, DriveSyncResult } from '@smm/shared/drive'
import { queryOptions, useMutation, useQueryClient, type MutateOptions } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useSession } from '@/features/session/api'
import { apiRequest } from '@/lib/api'
import { appNow } from '@/lib/clock'
import { formatCount } from './format'

export { DRIVE_ROOT_ID, DRIVE_VIEWS } from '@smm/shared/drive'
export type { DriveConnection, DriveFile, DriveFolder, DriveImage, DriveListing, DriveState, DriveView } from '@smm/shared/drive'

/* ── Formatting ────────────────────────────────────────────────────── */

/** `short` → "2 min ago", `long` → "2 minutes ago" (against the server clock). */
export function syncedAgo(ts: number, style: 'short' | 'long' = 'short') {
  const min = Math.floor((appNow() - ts) / 60_000)
  if (min < 1) return 'just now'
  if (style === 'short') return `${min} min ago`
  return `${min} ${min === 1 ? 'minute' : 'minutes'} ago`
}

export const fileTotal = (d: DriveState) => d.folder.counts.videos + d.folder.counts.images

/* ── Queries ───────────────────────────────────────────────────────── */

/** #14 — connection, content folder (+ path), storage, scheduled posts. Always 200, `connected: false` when off. */
export const driveQueryOptions = queryOptions({
  queryKey: ['drive'],
  queryFn: () => apiRequest<DriveState>('/api/drive'),
})

/** #15 — the indexed folder tree (Browse tree, Change folder options, file locations). */
export const driveFoldersQueryOptions = queryOptions({
  queryKey: ['drive', 'folders'],
  queryFn: () => apiRequest<DriveFolder[]>('/api/drive/folders'),
})

/** #16 — a folder or a view (`shared` | `recent` | `starred`). */
export const driveListingQueryOptions = (id: string) =>
  queryOptions({
    queryKey: ['drive', 'listing', id],
    queryFn: () => apiRequest<DriveListing>(`/api/drive/listings/${encodeURIComponent(id)}`),
  })

/** #17 — indexed files by id (input order; unknown ids are omitted). */
export const driveFilesByIdsQueryOptions = (ids: readonly string[]) =>
  queryOptions({
    queryKey: ['drive', 'files', [...ids]],
    queryFn: () => (ids.length === 0 ? Promise.resolve([] as DriveFile[]) : apiRequest<DriveFile[]>('/api/drive/files', { query: { ids } })),
  })

/** #18 — logo / profile-photo candidates for the Settings picker. */
export const driveImagesQueryOptions = queryOptions({
  queryKey: ['drive', 'images'],
  queryFn: () => apiRequest<DriveImages>('/api/drive/images'),
})

/* ── Mutations ─────────────────────────────────────────────────────── */

function useDriveCache() {
  const queryClient = useQueryClient()
  const patch = (fn: (d: DriveState) => DriveState) => queryClient.setQueryData<DriveState>(driveQueryOptions.queryKey, (old) => (old ? fn(old) : old))
  const snapshot = async () => {
    await queryClient.cancelQueries({ queryKey: driveQueryOptions.queryKey })
    return queryClient.getQueryData<DriveState>(driveQueryOptions.queryKey)
  }
  const restore = (prev?: DriveState) => prev && queryClient.setQueryData(driveQueryOptions.queryKey, prev)
  /** Everything that shows Drive data; a (dis)connect also pauses/resumes posts, so publishing views refresh too. */
  const refresh = ({ publishing = false }: { publishing?: boolean } = {}) =>
    Promise.all(
      [['drive'], ['library'], ['session'], ['settings', 'integrations'], ['create-post', 'drive-files'], ...(publishing ? [['calendar'], ['monitoring'], ['overview']] : [])].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    )
  return { queryClient, patch, snapshot, restore, refresh }
}

const failToast = () => toast.error('Something went wrong', { description: 'Please try again.', duration: Infinity })

/** Danger zone → "Disconnect and pause N posts". Optimistic: the Library flips to the "not connected" state at once. */
export function useDisconnectDrive() {
  const cache = useDriveCache()
  return useMutation({
    mutationFn: () => apiRequest<DriveState>('/api/drive/disconnect', { method: 'POST' }),
    onMutate: async () => {
      const prev = await cache.snapshot()
      cache.patch((d) => ({ ...d, connected: false }))
      return { prev }
    },
    onError: (_e, _v, ctx) => {
      cache.restore(ctx?.prev)
      failToast()
    },
    onSuccess: (d) => toast.success('Google Drive disconnected', { description: `${d.scheduledPosts} scheduled posts are paused until you reconnect.` }),
    onSettled: () => cache.refresh({ publishing: true }),
  })
}

/** The user closed the Google popup before finishing: not an error worth a toast. */
export class DriveConnectCancelledError extends Error {
  constructor() {
    super('Google Drive connection was cancelled')
    this.name = 'DriveConnectCancelledError'
  }
}

const POPUP_FEATURES = 'popup=yes,width=520,height=640'
const POLL_MS = 750
const CONNECT_TIMEOUT_MS = 5 * 60_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Live consent: the popup's `postMessage` short-circuits the wait; otherwise poll `GET /api/drive` (DESIGN §6.5). */
async function waitForConnect(popup: Window): Promise<DriveState> {
  const reply: { ok: boolean | null } = { ok: null }
  const onMessage = (e: MessageEvent) => {
    const data = e.data as { type?: unknown; ok?: unknown } | null
    if (e.origin === window.location.origin && data?.type === DRIVE_CONNECTED_MESSAGE) reply.ok = data.ok === true
  }
  window.addEventListener('message', onMessage)
  try {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS
    for (;;) {
      const done = popup.closed || reply.ok !== null
      const state = await apiRequest<DriveState>('/api/drive')
      if (state.connected) return state
      if (reply.ok === false) throw new Error('Google Drive was not connected')
      if (done) throw new DriveConnectCancelledError()
      if (Date.now() > deadline) throw new Error('Timed out waiting for Google Drive')
      await sleep(POLL_MS)
    }
  } finally {
    window.removeEventListener('message', onMessage)
  }
}

async function runConnect(popup: Window | null): Promise<DriveState> {
  try {
    const r = await apiRequest<DriveConnectResult>('/api/drive/connect', { method: 'POST', json: { popup: true } })
    if (r.state) {
      popup?.close()
      return r.state
    }
    if (!r.authorizeUrl) throw new Error('Google Drive did not return a consent URL')
    const win = popup && !popup.closed ? popup : window.open(r.authorizeUrl, 'relay-drive', POPUP_FEATURES)
    if (!win) {
      // Popup blocked: fall back to a full-page redirect (the callback lands on the Drive page).
      window.location.assign(r.authorizeUrl)
      return new Promise<DriveState>(() => {})
    }
    if (win === popup) win.location.href = r.authorizeUrl
    return await waitForConnect(win)
  } catch (e) {
    if (popup && !popup.closed) popup.close()
    throw e
  }
}

/** "Connect Google Drive" / "Reconnect Drive" — the OAuth round-trip, so not optimistic. */
export function useConnectDrive({ notify = true }: { notify?: boolean } = {}) {
  const cache = useDriveCache()
  const live = useSession().providerMode === 'live'
  const mutation = useMutation({
    mutationFn: runConnect,
    onError: (e) => {
      if (!(e instanceof DriveConnectCancelledError)) failToast()
    },
    onSuccess: (d) => {
      cache.patch(() => d)
      if (notify) toast.success('Google Drive connected', { description: `Showing ${formatCount(fileTotal(d))} files from ${d.folder.path}.` })
    },
    onSettled: () => cache.refresh({ publishing: true }),
  })
  // The consent popup must open inside the click (Safari, Chrome transient activation — REVIEW W2-2): open a blank
  // window now and point it at Google once the URL arrives. The sandbox has no consent screen, so no popup there.
  const mutate = (_variables?: void, options?: MutateOptions<DriveState, Error, Window | null>) =>
    mutation.mutate(live ? window.open('about:blank', 'relay-drive', POPUP_FEATURES) : null, options)
  return { ...mutation, mutate }
}

/** "Refresh" — re-index the content folder now. */
export function useSyncDrive() {
  const cache = useDriveCache()
  return useMutation({
    mutationFn: () => apiRequest<DriveSyncResult>('/api/drive/sync', { method: 'POST' }),
    onError: failToast,
    onSuccess: ({ changes, ...d }) => {
      cache.patch(() => d)
      const what = changes === 0 ? 'no changes since the last sync.' : `${formatCount(changes)} ${changes === 1 ? 'change' : 'changes'} picked up.`
      toast.success('Synced with Google Drive', { description: `${formatCount(fileTotal(d))} files · ${what}` })
    },
    onSettled: () => cache.refresh(),
  })
}

/** "Change folder" — point the Library at another Drive folder. Optimistic (from the folder tree cache). */
export function useChangeDriveFolder() {
  const cache = useDriveCache()
  return useMutation({
    mutationFn: (folderId: string) => apiRequest<DriveState>('/api/drive/folder', { method: 'PUT', json: { folderId } }),
    onMutate: async (folderId) => {
      const prev = await cache.snapshot()
      const folders = cache.queryClient.getQueryData<DriveFolder[]>(driveFoldersQueryOptions.queryKey) ?? []
      const folder = folderById(folders, folderId)
      if (folder) cache.patch((d) => ({ ...d, folderId, folder: { ...folder, path: folderPath(folders, folderId) } }))
      return { prev }
    },
    onError: (_e, _v, ctx) => {
      cache.restore(ctx?.prev)
      failToast()
    },
    onSuccess: (d) => toast.success('Content folder updated', { description: `The Library now lists media in ${d.folder.path}.` }),
    onSettled: () => cache.refresh(),
  })
}

/* ── Edits (full `drive` scope; editor and above) ──────────────────── */

/** The server's message when there is one (read-only Drive, a scheduled post uses the file, no edit right…). */
const editFailed = (what: string) => (e: unknown) => toast.error(`Couldn’t ${what}`, { description: e instanceof Error && e.message ? e.message : 'Please try again.' })

/** Rename a media file in Google Drive. Not optimistic: Google can refuse (a shared file without edit access). */
export function useRenameDriveFile() {
  const cache = useDriveCache()
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => apiRequest<DriveFile>(`/api/drive/files/${encodeURIComponent(id)}`, { method: 'PATCH', json: { name } }),
    onError: editFailed('rename the file'),
    onSuccess: (f) => toast.success('File renamed', { description: f.name }),
    onSettled: () => cache.refresh(),
  })
}

/** Move a media file to the Google Drive trash (restorable there for 30 days). */
export function useTrashDriveFile() {
  const cache = useDriveCache()
  return useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/api/drive/files/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onError: editFailed('delete the file'),
    onSuccess: () => toast.success('Moved to the Google Drive trash', { description: 'You can restore it from the trash in Google Drive for 30 days.' }),
    onSettled: () => cache.refresh(),
  })
}

/** New folder in Google Drive, inside `parentId` (`root` = My Drive). */
export function useCreateDriveFolder() {
  const cache = useDriveCache()
  return useMutation({
    mutationFn: ({ parentId, name }: { parentId: string; name: string }) => apiRequest<DriveFolder>('/api/drive/folders', { method: 'POST', json: { parentId, name } }),
    onError: editFailed('create the folder'),
    onSuccess: (f) => toast.success('Folder created', { description: f.name }),
    onSettled: () => cache.refresh(),
  })
}

/**
 * Several files to the Google Drive trash, four requests at a time. A file the server refuses (a scheduled post uses
 * it, no edit access…) is skipped and counted; the rest still go. Resolves with the ids that were trashed.
 */
export function useTrashDriveFiles() {
  const cache = useDriveCache()
  return useMutation({
    mutationFn: async (ids: readonly string[]) => {
      const trashed: string[] = []
      const skipped: string[] = []
      for (let i = 0; i < ids.length; i += 4) {
        const batch = ids.slice(i, i + 4)
        const results = await Promise.allSettled(batch.map((id) => apiRequest<void>(`/api/drive/files/${encodeURIComponent(id)}`, { method: 'DELETE' })))
        results.forEach((r, j) => (r.status === 'fulfilled' ? trashed.push(batch[j]!) : skipped.push(r.reason instanceof Error && r.reason.message ? r.reason.message : 'Please try again.')))
      }
      return { trashed, skipped }
    },
    onSuccess: ({ trashed, skipped }) => {
      const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`
      if (skipped.length === 0) toast.success(`${files(trashed.length)} moved to the Google Drive trash`, { description: 'You can restore them from the trash in Google Drive for 30 days.' })
      else if (trashed.length > 0) toast.warning(`${files(trashed.length)} moved to trash, ${skipped.length} skipped`, { description: skipped[0] })
      else toast.error(`Couldn’t delete ${files(skipped.length)}`, { description: skipped[0] })
    },
    onError: editFailed('delete the files'),
    onSettled: () => cache.refresh(),
  })
}
