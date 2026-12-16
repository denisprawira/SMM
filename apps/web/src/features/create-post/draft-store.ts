import { useSyncExternalStore } from 'react'
import { canBeFacebookReel, canBeShort, canBeStory, defaultSettings, STAGGER_OFFSET, type FacebookSettings, type InstagramSettings, type Platform, type SettingsFor, type TargetSettings, type TikTokPrivacy, type TikTokSettings, type YouTubeSettings, type YouTubeVisibility } from '@smm/shared'
import type { DriveFile, SocialAccount } from './api'

export { canBeFacebookReel, canBeShort, canBeStory, defaultSettings, STAGGER_OFFSET }
export type { FacebookSettings, InstagramSettings, SettingsFor, TargetSettings, TikTokPrivacy, TikTokSettings, YouTubeSettings, YouTubeVisibility }

/* ── Draft shape ───────────────────────────────────────────────────── */

export type Schedule = {
  mode: 'now' | 'schedule'
  /** Workspace-local date, `YYYY-MM-DD`. */
  date: string
  /** Minutes after midnight in `timezone`. */
  minutes: number
  timezone: string
  stagger: boolean
  /** Minutes after `minutes` for each target when staggering. */
  offsets: Record<string, number>
}

export type Draft = {
  mediaIds: string[]
  /** Account ids, in the order they were selected. */
  targetIds: string[]
  /** Shared defaults, applied to every target unless edited for it. */
  caption: string
  settings: Record<string, TargetSettings>
  /** `null` until the Schedule step is opened. */
  schedule: Schedule | null
  /** Targets the user has reviewed in Customize (drives the ✓ in the targets list). */
  visited: string[]
  /** Set after a blocked "Continue" so fields show their errors. */
  showErrors: boolean
  /** Has the user changed anything since the draft was created? */
  touched: boolean
}

/* ── Defaults ──────────────────────────────────────────────────────── */

export function blankDraft(): Draft {
  return { mediaIds: [], targetIds: [], caption: '', settings: {}, schedule: null, visited: [], showErrors: false, touched: false }
}

/* ── Store ─────────────────────────────────────────────────────────── */

let state: Draft = blankDraft()
let revisionKey = crypto.randomUUID()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export const draftStore = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  update(fn: (draft: Draft) => Draft) {
    state = { ...fn(state), touched: true }
    revisionKey = crypto.randomUUID()
    emit()
  },
  reset() {
    state = blankDraft()
    revisionKey = crypto.randomUUID()
    emit()
  },
  start(draft: Draft) {
    state = draft
    revisionKey = crypto.randomUUID()
    emit()
  },
  revision: () => revisionKey,
}

/** The whole draft; components derive what they need during render. */
export function useDraft() {
  return useSyncExternalStore(draftStore.subscribe, draftStore.get, draftStore.get)
}

/* ── Actions ───────────────────────────────────────────────────────── */

export const MAX_IMAGES = 10

/**
 * Start a new post from files picked in the Content Library / Drive browser.
 * Same rules as the media step: a post carries one video, or a carousel of up
 * to 10 images. Returns what made it in so the caller can say so.
 */
export function startDraftFromFiles(ids: readonly string[], knownFiles: readonly DriveFile[]) {
  const byId = new Map(knownFiles.map((file) => [file.id, file]))
  const files = ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))
  const video = files.find((f) => f.kind === 'video')
  const media = video ? [video] : files.slice(0, MAX_IMAGES)
  draftStore.start({ ...blankDraft(), mediaIds: media.map((f) => f.id), touched: true })
  return { added: media, skipped: ids.length - media.length }
}

/**
 * Select / deselect a Drive file. A video replaces the current selection;
 * images build a carousel of up to 10. Targets the new media can't publish
 * to are dropped. Returns `false` when the image limit blocks the change.
 */
export function toggleMedia(file: DriveFile, files: DriveFile[]): boolean {
  const d = draftStore.get()
  const selected = d.mediaIds.includes(file.id)
  let mediaIds: string[]
  if (selected) mediaIds = d.mediaIds.filter((id) => id !== file.id)
  else if (file.kind === 'video') mediaIds = [file.id]
  else {
    const current = files.filter((f) => d.mediaIds.includes(f.id))
    const images = current.every((f) => f.kind === 'image') ? d.mediaIds : []
    if (images.length >= MAX_IMAGES) return false
    mediaIds = [...images, file.id]
  }
  const media = files.filter((f) => mediaIds.includes(f.id))
  draftStore.update((draft) => {
    const targetIds = draft.targetIds.filter((id) => {
      const platform = draft.settings[id]?.platform
      return !platform || media.every((m) => !m.unsupported.includes(platform))
    })
    const settings = { ...draft.settings }
    // Shorts need a short vertical video, Instagram Stories a video up to 60 s; fall back otherwise.
    for (const id of targetIds) {
      const s = settings[id]
      if (s?.platform === 'youtube' && s.publishAs === 'short' && !canBeShort(media[0])) settings[id] = { ...s, publishAs: 'video' }
      if (s?.platform === 'instagram' && s.publishAs === 'story' && !canBeStory(media[0])) settings[id] = { ...s, publishAs: 'reel' }
    }
    return { ...draft, mediaIds, targetIds, settings }
  })
  return true
}

export function setTargets(accounts: SocialAccount[], media?: DriveFile) {
  draftStore.update((draft) => {
    const settings = { ...draft.settings }
    for (const a of accounts) settings[a.id] ??= defaultSettings(a.platform, media)
    return { ...draft, targetIds: accounts.map((a) => a.id), settings }
  })
}

export function toggleTarget(account: SocialAccount, media?: DriveFile) {
  draftStore.update((draft) => {
    if (draft.targetIds.includes(account.id)) return { ...draft, targetIds: draft.targetIds.filter((id) => id !== account.id) }
    const settings = { ...draft.settings, [account.id]: draft.settings[account.id] ?? defaultSettings(account.platform, media) }
    return { ...draft, targetIds: [...draft.targetIds, account.id], settings }
  })
}

export function setSharedCaption(caption: string) {
  draftStore.update((draft) => ({ ...draft, caption }))
}

export function updateSettings<P extends Platform>(targetId: string, patch: Partial<Omit<SettingsFor<P>, 'platform'>>) {
  draftStore.update((draft) => {
    const current = draft.settings[targetId]
    if (!current) return draft
    return { ...draft, settings: { ...draft.settings, [targetId]: { ...current, ...patch } as TargetSettings } }
  })
}

/** "Reset to shared": drop the per-target caption override. */
export function resetToShared(targetId: string) {
  draftStore.update((draft) => {
    const s = draft.settings[targetId]
    if (!s) return draft
    const next: TargetSettings = s.platform === 'youtube' ? { ...s, description: null } : { ...s, caption: null }
    return { ...draft, settings: { ...draft.settings, [targetId]: next } }
  })
}

export function markVisited(targetId: string) {
  const d = draftStore.get()
  if (d.visited.includes(targetId)) return
  draftStore.update((draft) => ({ ...draft, visited: [...draft.visited, targetId] }))
}

export function setShowErrors(showErrors: boolean) {
  if (draftStore.get().showErrors === showErrors) return
  draftStore.update((draft) => ({ ...draft, showErrors }))
}

export function setSchedule(patch: Partial<Schedule>) {
  draftStore.update((draft) => (draft.schedule ? { ...draft, schedule: { ...draft.schedule, ...patch } } : draft))
}

/** First visit to the Schedule step: next best time, staggered by platform. */
export function ensureSchedule(defaults: Schedule) {
  if (draftStore.get().schedule) return
  draftStore.update((draft) => ({ ...draft, schedule: defaults }))
}
