import { calendarTzIana, CALENDAR_TIMEZONES, wallClockInstant } from '@smm/shared'
import type { CalendarPost, CalendarStatus, CalendarTarget, DeleteEverywhereResult } from '@smm/shared/calendar'
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, apiRequest } from '@/lib/api'
import { appNow, appToday, workspaceTimeZone } from '@/lib/clock'
import { PLATFORM_LABEL, type Platform } from '@/lib/types'
import { dateOf, formatWhen } from './date-utils'

export { CalendarPostSchema, CalendarPostsSchema, CalendarStatusSchema } from '@smm/shared/calendar'
export type { CalendarPost, CalendarStatus, CalendarTarget }

/* ── Calendar view models ─────────────────────────────────────────── */

export const CALENDAR_VIEWS = ['month', 'week', 'day'] as const
export type CalendarView = (typeof CALENDAR_VIEWS)[number]
export const CALENDAR_STATUSES = ['scheduled', 'processing', 'published', 'failed', 'draft'] as const satisfies readonly CalendarStatus[]
export const CALENDAR_PLATFORMS = ['tiktok', 'instagram', 'facebook', 'youtube'] as const satisfies readonly Platform[]
export type CalendarFilters = { platform?: Platform; status?: CalendarStatus; account?: string }
export type CalendarSearch = CalendarFilters & { view?: CalendarView; date?: string; post?: string }
export type CalendarAccount = { id: string; platform: Platform; handle: string }
export type CalendarEntry = { key: string; post: CalendarPost; at: string; targets: CalendarTarget[]; status: CalendarStatus }

export const calendarToday = () => appToday()
export const calendarNow = () => {
  const now = new Date(appNow())
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: workspaceTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const v = (key: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === key)?.value ?? '00'
  return `${v('year')}-${v('month')}-${v('day')}T${v('hour')}:${v('minute')}`
}
export const TIMEZONES = CALENDAR_TIMEZONES.map((tz) => tz.label)

export const STATUS_LABEL: Record<CalendarStatus, string> = {
  scheduled: 'Scheduled', processing: 'Processing', published: 'Published', failed: 'Failed', draft: 'Draft',
}

export function aggregateStatus(targets: CalendarTarget[]): CalendarStatus {
  if (targets.some((t) => t.status === 'failed')) return 'failed'
  if (targets.some((t) => t.status === 'processing')) return 'processing'
  if (targets.every((t) => t.status === 'published')) return 'published'
  if (targets.every((t) => t.status === 'draft')) return 'draft'
  return 'scheduled'
}

export function entryStatusLabel(targets: CalendarTarget[]) {
  const status = aggregateStatus(targets)
  if (status === 'processing') {
    const t = targets.find((x) => x.status === 'processing')!
    return `Processing · uploading to ${PLATFORM_LABEL[t.platform]}`
  }
  if (status === 'failed') {
    const failed = targets.filter((x) => x.status === 'failed')
    return failed.length === 1 && failed[0].error ? `Failed · ${failed[0].error}` : `Failed · ${failed.length} of ${targets.length} targets`
  }
  return STATUS_LABEL[status]
}

export const isMovable = (t: CalendarTarget) => t.status === 'scheduled' || t.status === 'draft' || t.status === 'failed'
export const isPast = (at: string, timezone: string) => {
  const instant = wallClockInstant(at, calendarTzIana(timezone) ?? timezone)
  return !instant || instant.getTime() <= appNow()
}

export function matchesTarget(t: CalendarTarget, f: CalendarFilters) {
  return (!f.platform || t.platform === f.platform) && (!f.status || t.status === f.status) && (!f.account || t.accountId === f.account)
}
export const hasFilters = (f: CalendarFilters) => Boolean(f.platform || f.status || f.account)

/** Keeps only matching targets; drops posts with none left. */
export function filterPosts(posts: CalendarPost[], f: CalendarFilters): CalendarPost[] {
  if (!hasFilters(f)) return posts
  return posts.flatMap((p) => {
    const targets = p.targets.filter((t) => matchesTarget(t, f))
    return targets.length ? [{ ...p, targets }] : []
  })
}

/** Groups each post's targets by time → one entry per (post, time), sorted by time. */
export function toEntries(posts: CalendarPost[]): CalendarEntry[] {
  const entries: CalendarEntry[] = []
  for (const post of posts) {
    const byAt = new Map<string, CalendarTarget[]>()
    for (const target of post.targets) byAt.set(target.at, [...(byAt.get(target.at) ?? []), target])
    for (const [at, targets] of byAt) entries.push({ key: `${post.id}@${at}`, post, at, targets, status: aggregateStatus(targets) })
  }
  return entries.sort((a, b) => a.at.localeCompare(b.at) || a.post.title.localeCompare(b.post.title))
}

export function entriesByDate(entries: CalendarEntry[]) {
  const map = new Map<string, CalendarEntry[]>()
  for (const entry of entries) map.set(dateOf(entry.at), [...(map.get(dateOf(entry.at)) ?? []), entry])
  return map
}

/* ── Queries ───────────────────────────────────────────────────────── */

export const calendarQueryOptions = (month: string) => queryOptions({
  queryKey: ['calendar', month],
  queryFn: () => apiRequest<CalendarPost[]>('/api/calendar/posts', { query: { month } }),
})

/* ── Mutations ─────────────────────────────────────────────────────── */

function useOptimisticCalendar() {
  const queryClient = useQueryClient()
  return {
    async apply(update: (posts: CalendarPost[]) => CalendarPost[]) {
      await queryClient.cancelQueries({ queryKey: ['calendar'] })
      const snapshots = queryClient.getQueriesData<CalendarPost[]>({ queryKey: ['calendar'] })
      queryClient.setQueriesData<CalendarPost[]>({ queryKey: ['calendar'] }, (old) => (old ? update(old) : old))
      return { snapshots }
    },
    rollback(ctx?: { snapshots: [readonly unknown[], CalendarPost[] | undefined][] }) {
      ctx?.snapshots.forEach(([key, data]) => queryClient.setQueryData(key, data))
    },
    settle: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['calendar'] }),
      queryClient.invalidateQueries({ queryKey: ['monitoring'] }),
      queryClient.invalidateQueries({ queryKey: ['overview'] }),
      queryClient.invalidateQueries({ queryKey: ['session'] }),
    ]),
  }
}

const genericError = () => toast.error('Something went wrong', { description: 'Please try again.', duration: Infinity })
/** 404 on a delete: the post is already gone (another tab, a double click) — nothing to undo or report. */
const alreadyGone = (error: unknown) => error instanceof ApiError && error.status === 404
export type RescheduleInput = { postId: string; changes: { targetId: string; at: string }[]; timezone?: string }

function applyReschedule(post: CalendarPost, input: RescheduleInput): CalendarPost {
  return {
    ...post,
    timezone: input.timezone ?? post.timezone,
    targets: post.targets.map((target) => {
      const change = input.changes.find((c) => c.targetId === target.id)
      if (!change) return target
      return { ...target, at: change.at, status: target.status === 'failed' ? 'scheduled' : target.status, error: target.status === 'failed' ? undefined : target.error }
    }),
  }
}

export function useReschedulePost() {
  const cache = useOptimisticCalendar()
  return useMutation({
    mutationFn: (input: RescheduleInput) => apiRequest<CalendarPost>(`/api/posts/${encodeURIComponent(input.postId)}/schedule`, {
      method: 'PATCH', json: { changes: input.changes, ...(input.timezone ? { timezone: input.timezone } : {}) },
    }),
    onMutate: (input) => cache.apply((posts) => posts.map((post) => (post.id === input.postId ? applyReschedule(post, input) : post))),
    onError: (_error, _input, ctx) => { cache.rollback(ctx); genericError() },
    onSuccess: (post, input) => {
      const at = input.changes[0]?.at
      const moved = input.changes.length
      toast.success('Post rescheduled', { description: at ? `${post.title} · ${formatWhen(at)}${moved > 1 ? ` · ${moved} targets` : ''}` : post.title })
    },
    onSettled: cache.settle,
  })
}

export function useDeletePost() {
  const cache = useOptimisticCalendar()
  const restore = useMutation({
    mutationFn: (post: CalendarPost) => apiRequest<CalendarPost>(`/api/posts/${encodeURIComponent(post.id)}/restore`, { method: 'POST' }),
    onMutate: (post) => cache.apply((posts) => [...posts, post]),
    onError: (_error, _post, ctx) => { cache.rollback(ctx); genericError() },
    onSuccess: (post) => toast.success('Post restored', { description: `${post.title} is back on the calendar.` }),
    onSettled: cache.settle,
  })
  return useMutation({
    mutationFn: (post: CalendarPost) => apiRequest<CalendarPost>(`/api/posts/${encodeURIComponent(post.id)}`, { method: 'DELETE' }),
    onMutate: (post) => cache.apply((posts) => posts.filter((candidate) => candidate.id !== post.id)),
    onError: (error, _post, ctx) => {
      if (alreadyGone(error)) return
      cache.rollback(ctx)
      genericError()
    },
    onSuccess: (post) => toast.success('Post deleted', {
      description: `${post.title} was removed from the calendar. The file stays in your Drive.`,
      action: { label: 'Undo', onClick: () => restore.mutate(post) },
    }),
    onSettled: cache.settle,
  })
}

/** Deletes the live copies on each platform, then the post (no undo — platform deletes are permanent). */
export function useDeleteEverywhere() {
  const cache = useOptimisticCalendar()
  const names = (platforms: Platform[]) => [...new Set(platforms)].map((p) => PLATFORM_LABEL[p]).join(', ')
  return useMutation({
    mutationFn: (post: CalendarPost) => apiRequest<DeleteEverywhereResult>(`/api/posts/${encodeURIComponent(post.id)}/delete-everywhere`, { method: 'POST' }),
    // Hidden at once so it can't be opened and deleted again while the platforms answer; a failure refetches it.
    onMutate: (post) => {
      toast.loading('Deleting from platforms…', { id: 'delete-everywhere' })
      return cache.apply((posts) => posts.filter((candidate) => candidate.id !== post.id))
    },
    onError: (error, _post, ctx) => {
      toast.dismiss('delete-everywhere')
      if (alreadyGone(error)) return
      cache.rollback(ctx)
      genericError()
    },
    onSuccess: (r) => {
      const done = r.removed.length ? `Deleted from ${names(r.removed)}.` : ''
      if (!r.deleted) {
        const why = r.failed.map((f) => `${PLATFORM_LABEL[f.platform]}: ${f.message}`).join(' ')
        toast.error('Couldn’t delete everywhere', { id: 'delete-everywhere', description: [why, done, 'The post stays in Relay so you can try again.'].filter(Boolean).join(' '), duration: Infinity })
        return
      }
      const manual = r.manual.length ? `${names(r.manual)} doesn’t let apps delete posts — delete it in the ${names(r.manual)} app.` : ''
      toast.success('Post deleted', { id: 'delete-everywhere', description: [done, manual].filter(Boolean).join(' ') || `${r.post.title} was removed from the calendar.`, duration: manual ? Infinity : undefined })
    },
    onSettled: cache.settle,
  })
}

export function useRetryPost() {
  const cache = useOptimisticCalendar()
  return useMutation({
    mutationFn: (post: CalendarPost) => apiRequest<CalendarPost>(`/api/posts/${encodeURIComponent(post.id)}/retry`, { method: 'POST', query: { wait: true } }),
    onMutate: (post) => cache.apply((posts) => posts.map((p) => p.id === post.id ? {
      ...p, targets: p.targets.map((target) => target.status === 'failed' ? { ...target, status: 'processing' as const, error: undefined } : target),
    } : p)),
    onError: (_error, _post, ctx) => { cache.rollback(ctx); genericError() },
    onSuccess: (post, original) => {
      const retried = original.targets.filter((target) => target.status === 'failed')
      const platforms = [...new Set(retried.map((target) => PLATFORM_LABEL[target.platform]))].join(', ')
      if (post.pending) {
        toast.success('Retry in progress', { description: `${post.title} is still processing. Track each target in Post Monitoring.` })
        return
      }
      const fresh = new Map(post.targets.map((target) => [target.id, target]))
      const outcomes = retried.map((target) => fresh.get(target.id)?.status)
      if (outcomes.every((status) => status === 'published')) {
        toast.success('Retry succeeded', { description: `${post.title} was published to ${platforms}.` })
      } else if (outcomes.some((status) => status === 'failed')) {
        const failure = post.targets.find((target) => retried.some((old) => old.id === target.id) && target.status === 'failed')
        toast.error('Retry failed', { description: failure?.error ?? `The retry to ${platforms} failed.` })
      } else {
        toast.success('Retry queued', { description: `${post.title} will be sent to ${platforms} as scheduled.` })
      }
    },
    onSettled: cache.settle,
  })
}
