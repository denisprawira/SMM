import { aspectLabel, formatDuration, mediaCompat } from '@smm/shared'
import type { ScheduleResult } from '@smm/shared/create-post'
import type { DriveFile as LibraryFile } from '@smm/shared/library'
import type { DriveState } from '@smm/shared/drive'
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { runReconnect } from '@/features/accounts/api'
import type { SocialAccount as ApiSocialAccount } from '@smm/shared/accounts'
import { apiRequest, apiUpload, ApiError } from '@/lib/api'
import type { ConnectionStatus, MediaKind, Platform, ThumbnailTone } from '@/lib/types'
import type { Draft } from './draft-store'

/* ── View models used by the existing Create Post components ───────── */

export type DriveFile = {
  id: string
  name: string
  kind: MediaKind
  format: string
  duration?: string
  durationSec?: number
  sizeMb: number
  aspect: string
  resolution: string
  tone: ThumbnailTone
  thumbnailUrl?: string
  source: 'drive' | 'local'
  unsupported: Platform[]
  warning?: string
}

export type AccountKind = 'Business' | 'Creator' | 'Channel' | 'Brand channel' | 'Page'
export type SocialAccount = {
  id: string
  platform: Platform
  name: string
  handle: string
  kind: AccountKind
  initials: string
  status: ConnectionStatus
  audienceTz: string
}
export type BestTime = { date: string; minutes: number; label: string }
export type { ScheduleResult }
export type SavedDraft = Draft

export function toMediaFile(file: LibraryFile): DriveFile {
  const compat = mediaCompat({ kind: file.kind, durationSec: file.durationSec, width: file.width, height: file.height })
  return {
    id: file.id,
    name: file.name,
    kind: file.kind,
    format: file.format,
    ...(file.durationSec !== undefined ? { duration: formatDuration(file.durationSec), durationSec: file.durationSec } : {}),
    sizeMb: file.sizeMb,
    aspect: aspectLabel(file.width, file.height),
    resolution: `${file.width}×${file.height}`,
    tone: file.tone,
    ...(file.thumbnailUrl ? { thumbnailUrl: file.thumbnailUrl } : {}),
    source: file.source ?? 'drive',
    unsupported: compat.unsupported,
    ...(compat.warning ? { warning: compat.warning } : {}),
  }
}

export const driveStateQueryOptions = queryOptions({
  queryKey: ['create-post', 'drive-state'],
  queryFn: () => apiRequest<DriveState>('/api/drive'),
  staleTime: 60_000,
})

/** Drive media are references; local uploads live in workspace storage. */
export const driveFilesQueryOptions = queryOptions({
  queryKey: ['create-post', 'drive-files'],
  queryFn: async () => {
    const [drive, local] = await Promise.all([
      apiRequest<DriveState>('/api/drive'),
      apiRequest<LibraryFile[]>('/api/local-media').catch(() => [] as LibraryFile[]),
    ])
    const remote = drive.connected
      ? await apiRequest<LibraryFile[]>('/api/library/files', { query: { folderId: drive.folderId } })
      : []
    return [...local, ...remote].map(toMediaFile)
  },
  staleTime: 5 * 60_000,
})

export const accountsQueryOptions = queryOptions({
  queryKey: ['create-post', 'accounts'],
  queryFn: async () => {
    const accounts = await apiRequest<ApiSocialAccount[]>('/api/accounts')
    return accounts.map((account): SocialAccount => ({
      id: account.id,
      platform: account.platform,
      name: account.name,
      handle: account.platform === 'facebook' ? 'Page' : account.handle,
      kind: account.accountType,
      initials: account.initials,
      status: account.status,
      audienceTz: account.audienceTz,
    }))
  },
})

export const draftQueryOptions = queryOptions({
  queryKey: ['create-post', 'draft'],
  queryFn: () => apiRequest<Draft>('/api/drafts/current'),
})

export const bestTimesQueryOptions = queryOptions({
  queryKey: ['create-post', 'best-times'],
  queryFn: () => apiRequest<BestTime[]>('/api/analytics/best-times', { query: { limit: 3 } }),
  staleTime: 5 * 60_000,
})

export const occupancyQueryOptions = (date: string) => queryOptions({
  queryKey: ['create-post', 'occupancy', date],
  queryFn: () => apiRequest<Record<string, number[]>>('/api/calendar/occupancy', { query: { from: date, to: date } }),
  staleTime: 30_000,
})

const draftShape = (draft: Draft) => ({
  mediaIds: draft.mediaIds,
  targetIds: draft.targetIds,
  caption: draft.caption,
  settings: draft.settings,
  schedule: draft.schedule,
  visited: draft.visited,
})

type ProbedMedia = { width?: number; height?: number; durationSec?: number; thumbnail?: Blob }

function probeImage(url: string): Promise<ProbedMedia> {
  return new Promise((resolve) => {
    const img = new Image()
    const timer = window.setTimeout(() => resolve({}), 4000)
    img.onload = () => {
      window.clearTimeout(timer)
      resolve({ width: img.naturalWidth || undefined, height: img.naturalHeight || undefined })
    }
    img.onerror = () => {
      window.clearTimeout(timer)
      resolve({})
    }
    img.src = url
  })
}

function probeVideo(url: string): Promise<ProbedMedia> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    video.preload = 'metadata'
    video.muted = true
    video.playsInline = true
    let done = false
    const finish = (res: ProbedMedia) => {
      if (done) return
      done = true
      window.clearTimeout(timer)
      video.removeAttribute('src')
      video.load()
      resolve(res)
    }
    const timer = window.setTimeout(() => {
      finish({
        width: video.videoWidth || undefined,
        height: video.videoHeight || undefined,
        durationSec: Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : undefined,
      })
    }, 5000)
    video.onloadedmetadata = () => {
      const targetTime = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(1, video.duration * 0.25) : 0
      try {
        video.currentTime = targetTime
      } catch {
        finish({
          width: video.videoWidth || undefined,
          height: video.videoHeight || undefined,
          durationSec: Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : undefined,
        })
      }
    }
    video.onseeked = () => {
      const w = video.videoWidth
      const h = video.videoHeight
      const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : undefined
      if (!w || !h) {
        finish({ durationSec })
        return
      }
      const scale = Math.min(1, 640 / Math.max(w, h))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(w * scale))
      canvas.height = Math.max(1, Math.round(h * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        finish({ width: w, height: h, durationSec })
        return
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      canvas.toBlob(
        (blob) => finish({ width: w, height: h, durationSec, ...(blob ? { thumbnail: blob } : {}) }),
        'image/jpeg',
        0.85,
      )
    }
    video.onerror = () => finish({})
    video.src = url
  })
}

async function probeMediaFile(file: File): Promise<ProbedMedia> {
  const url = URL.createObjectURL(file)
  try {
    if (file.type.startsWith('video/')) return await probeVideo(url)
    if (file.type.startsWith('image/')) return await probeImage(url)
    return {}
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function useUploadLocalMedia() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (files: File[]): Promise<DriveFile[]> => {
      const uploaded: DriveFile[] = []
      for (const file of files) {
        const meta = await probeMediaFile(file)
        let dto = await apiUpload<LibraryFile>('/api/local-media', file, {
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name),
            ...(meta.width ? { 'X-Media-Width': String(meta.width) } : {}),
            ...(meta.height ? { 'X-Media-Height': String(meta.height) } : {}),
            ...(meta.durationSec !== undefined ? { 'X-Media-Duration-Sec': String(meta.durationSec) } : {}),
          },
        })
        if (meta.thumbnail) {
          dto = await apiUpload<LibraryFile>(`/api/local-media/${encodeURIComponent(dto.id)}/thumbnail`, meta.thumbnail, {
            headers: { 'Content-Type': 'image/jpeg' },
          }).catch(() => dto)
        }
        uploaded.push(toMediaFile(dto))
      }
      return uploaded
    },
    onSuccess: async (uploaded) => {
      await queryClient.invalidateQueries({ queryKey: driveFilesQueryOptions.queryKey })
      const noun = uploaded.length === 1 ? uploaded[0].name : `${uploaded.length} files`
      toast.success('Uploaded', { description: `${noun} ready to schedule.` })
    },
    onError: (err) => {
      const msg = err instanceof ApiError ? err.message : 'Could not upload file. Please try again.'
      toast.error('Upload failed', { description: msg, duration: Infinity })
    },
  })
}

export function useDeleteLocalMedia() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/api/local-media/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: driveFilesQueryOptions.queryKey }),
    onError: () => toast.error('Couldn’t remove upload', { description: 'Please try again.' }),
  })
}

/** Rename a device upload (the name shown in Relay; the stored file keeps its key). */
export function useRenameLocalMedia() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => apiRequest<LibraryFile>(`/api/local-media/${encodeURIComponent(id)}`, { method: 'PATCH', json: { name } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: driveFilesQueryOptions.queryKey }),
    onError: () => toast.error('Couldn’t rename upload', { description: 'Please try again.' }),
  })
}

/** Reconnect an account needing reauthorization; the account API owns OAuth popup handling. */
export function useReconnectAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ account, popup }: { account: SocialAccount; popup: Window | null }) => runReconnect([account.id], popup),
    onSuccess: (accounts) => {
      const account = accounts[0]
      if (account) toast.success('Account reconnected', { description: `${account.name} (${account.handle === 'Page' ? 'Facebook Page' : account.handle}) can publish again.` })
    },
    onError: () => toast.error('Couldn’t reconnect', { description: 'Please try again.', duration: Infinity }),
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['accounts'] }),
      queryClient.invalidateQueries({ queryKey: accountsQueryOptions.queryKey }),
      queryClient.invalidateQueries({ queryKey: ['calendar'] }),
    ]),
  })
}

/** Persist the current editing state, excluding the UI-only showErrors/touched flags. */
export function useSaveDraft() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: ['create-post', 'save-draft'],
    mutationFn: ({ draft }: { draft: Draft; manual?: boolean }) => apiRequest<{ ok: true; savedAt: string }>('/api/drafts/current', {
      method: 'PUT', json: { draft: draftShape(draft) },
    }),
    onSuccess: (_result, { manual, draft }) => {
      queryClient.setQueryData(draftQueryOptions.queryKey, { ...draft, showErrors: false, touched: true })
      if (manual) toast.success('Draft saved', { description: 'Pick up where you left off any time from Create post.' })
    },
    onError: (_error, { manual }) => {
      if (manual) toast.error('Couldn’t save draft', { description: 'Please try again.', duration: Infinity })
    },
  })
}

/** Create publishing targets on the server and return their ids and actual scheduled instants. */
export function useSchedulePosts() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ draft, mode, idempotencyKey }: { draft: Draft; mode: 'now' | 'schedule'; idempotencyKey: string }) =>
      apiRequest<ScheduleResult>('/api/posts', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        json: { draft: draftShape(draft), mode },
      }),
    onSuccess: (result) => {
      const n = result.jobs.length
      const noun = `${n} ${n === 1 ? 'post' : 'posts'}`
      if (result.mode === 'now') toast.success(`${noun} publishing`, { description: 'Track each target in Post Monitoring.' })
      else toast.success(`${noun} scheduled`, { description: `${result.title} is on the calendar.` })
      void queryClient.invalidateQueries({ queryKey: ['overview'] })
      void queryClient.invalidateQueries({ queryKey: ['calendar'] })
      void queryClient.invalidateQueries({ queryKey: ['monitoring'] })
      void queryClient.invalidateQueries({ queryKey: ['session'] })
      void queryClient.invalidateQueries({ queryKey: ['create-post', 'draft'] })
    },
    onError: () => toast.error('Couldn’t schedule posts', { description: 'Nothing was published. Please try again.', duration: Infinity }),
  })
}
