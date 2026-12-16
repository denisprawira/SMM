import { accountDisplayLabel, addDaysIso, type ConnectionStatus } from '@smm/shared'
import {
  buildTimeline as buildTimelineIn,
  MONITORING_CSV_FILENAME,
  MONITORING_SEARCH_MAX,
  MONITORING_STATUS_TABS,
  MonitoringRangeSchema,
  monthRangeKey,
  type MonitoringRange,
  publishedLabelAt,
  scheduledLabelAt,
  type FailedCount,
  type JobDetail,
  type JobPost,
  type JobsPage,
  type JobTarget,
  type Outcome,
  type TimelineEvent,
} from '@smm/shared/monitoring'
import { queryOptions, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiDownload, apiRequest, isApiError } from '@/lib/api'
import { appToday, workspaceTimeZone } from '@/lib/clock'
import { PLATFORM_LABEL, type Platform, type PublishStatus } from '@/lib/types'

export type { JobError, JobDetail, JobPost, JobsPage, JobTarget, StatusCounts, TimelineEvent } from '@smm/shared/monitoring'
export { formatClock, STATUS_LABEL } from '@smm/shared/monitoring'

/* ── Search params (URL state) ─────────────────────────────────────── */

/** Status tabs, in Figma order. `undefined` = "All targets". */
export const STATUS_TABS = MONITORING_STATUS_TABS

export type DateRange = MonitoringRange

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `nov-2025` + "Nov 1 – Nov 30, 2025" for the month containing `date` (`YYYY-MM-DD`). */
function monthOption(date: string): { value: DateRange; label: string } {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  const mon = MONTH_SHORT[month - 1]
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return { value: monthRangeKey(date), label: `${mon} 1 – ${mon} ${lastDay}, ${year}` }
}

/**
 * Figma order: this month, last 7 / next 7 days, last month — relative to the app clock (the sandbox's frozen
 * "now" gives the mock's Nov / Oct 2025; live mode follows the real date).
 */
export function dateRanges(today = appToday()): { value: DateRange; label: string }[] {
  const lastMonth = addDaysIso(`${today.slice(0, 7)}-01`, -1)
  return [monthOption(today), { value: 'last-7', label: 'Last 7 days' }, { value: 'next-7', label: 'Next 7 days' }, monthOption(lastMonth)]
}

/** The current month (`dec-2026`). */
export const defaultRange = (): DateRange => monthRangeKey(appToday())

export const PLATFORMS = ['tiktok', 'instagram', 'facebook', 'youtube'] as const satisfies readonly Platform[]

/** Social account id (`acc_*`). */
export type AccountId = string
const ACCOUNT_ID_RE = /^acc_[A-Za-z0-9_-]{1,60}$/

export type MonitoringSearch = {
  status?: PublishStatus
  platform?: Platform
  account?: AccountId
  range?: DateRange
  q?: string
  page?: number
  /** "Group by post" switch — on by default, `false` lists every target as its own row. */
  grouped?: boolean
}

const oneOf = <T extends string>(values: readonly T[], v: unknown): T | undefined => (values.includes(v as T) ? (v as T) : undefined)

/** `validateSearch` for `/monitoring` — defaults are omitted from the URL. Unknown account ids simply match nothing. */
export function parseMonitoringSearch(search: Record<string, unknown>): MonitoringSearch {
  const page = Number(search.page)
  const range = MonitoringRangeSchema.safeParse(search.range).data
  return {
    status: oneOf(STATUS_TABS, search.status),
    platform: oneOf(PLATFORMS, search.platform),
    account: typeof search.account === 'string' && ACCOUNT_ID_RE.test(search.account) ? search.account : undefined,
    range: range === defaultRange() ? undefined : range,
    q: typeof search.q === 'string' && search.q.trim() ? search.q : undefined,
    page: Number.isInteger(page) && page > 1 ? page : undefined,
    grouped: search.grouped === false || search.grouped === 'false' ? false : undefined,
  }
}

/* ── Account filter (GET /api/accounts, DESIGN §9.8 #2) ───────────── */

/** The fields of `GET /api/accounts` the filter needs. */
type AccountRow = { id: string; platform: Platform; name: string; handle: string; status: ConnectionStatus; hasTargets?: boolean }
export type AccountOption = { value: AccountId; label: string }

/**
 * Account filter options in account order: connected accounts, plus accounts that need reauth but have targets
 * (`@handle · Platform`).
 */
export const monitoringAccountsQueryOptions = queryOptions({
  queryKey: ['monitoring', 'accounts'],
  queryFn: async (): Promise<AccountOption[]> => {
    const accounts = await apiRequest<AccountRow[]>('/api/accounts')
    return accounts
      .filter((a) => a.status === 'connected' || (a.status === 'reauth' && a.hasTargets === true))
      .map((a) => ({ value: a.id, label: `${accountDisplayLabel(a)} · ${PLATFORM_LABEL[a.platform]}` }))
  },
  staleTime: 5 * 60_000,
})

/* ── Formatting helpers (shared by table, cards and drawer) ────────── */

/** "Nov 19, 9:00 AM" · "Today, 12:30 PM" · "Not scheduled" (workspace zone, server clock). */
export function scheduledLabel(post: JobPost) {
  return scheduledLabelAt(post.scheduledAt, workspaceTimeZone(), appToday())
}

/** Mobile meta: "Nov 19 · 9:00 AM". */
export function scheduledShort(post: JobPost) {
  return scheduledLabelAt(post.scheduledAt, workspaceTimeZone(), appToday(), ' · ')
}

export function publishedLabel(post: JobPost, target: JobTarget) {
  if (target.status !== 'published') return null
  const at = target.publishedAt ?? (post.scheduledAt ? new Date(Date.parse(post.scheduledAt) + (target.publishedAfter ?? 1) * 60_000).toISOString() : null)
  return publishedLabelAt(at, workspaceTimeZone(), appToday())
}

export const formatSize = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`)
export const fileMeta = (post: JobPost) => `${post.file} · ${post.duration} · ${formatSize(post.sizeMb)}`
export const targetsLabel = (n: number) => `${n} ${n === 1 ? 'target' : 'targets'}`
export const driveUrl = (post: JobPost) => `https://drive.google.com/drive/search?q=${encodeURIComponent(post.file)}`

/** Order of the per-status pills on a post row (Figma: "2 published", "1 failed"). */
const SUMMARY_ORDER: PublishStatus[] = ['published', 'processing', 'scheduled', 'failed', 'draft', 'cancelled']

export function statusSummary(post: JobPost) {
  return SUMMARY_ORDER.flatMap((status) => {
    const count = post.targets.filter((t) => t.status === status).length
    if (count === 0) return []
    const label = status === 'draft' ? 'Draft' : `${count} ${status}`
    return [{ status, count, label }]
  })
}

/** The job the drawer opens on for a post: first failed, else processing, else the first target. */
export function focusJobId(post: JobPost) {
  return (post.targets.find((t) => t.status === 'failed') ?? post.targets.find((t) => t.status === 'processing') ?? post.targets[0]).id
}

/** Per-target job timeline for the drawer (workspace zone, server clock). */
export function buildTimeline(post: JobPost, target: JobTarget): TimelineEvent[] {
  return buildTimelineIn(post, target, workspaceTimeZone(), appToday())
}

/** Expanded by default (Figma shows these three open). */
export const DEFAULT_EXPANDED = ['post_spring', 'post_studio', 'post_seams']

/* ── Queries ───────────────────────────────────────────────────────── */

type Filters = Required<Pick<MonitoringSearch, 'range' | 'grouped' | 'page'>> & Omit<MonitoringSearch, 'range' | 'grouped' | 'page'>

const normalize = (s: MonitoringSearch): Filters => ({ ...s, range: s.range ?? defaultRange(), grouped: s.grouped ?? true, page: s.page ?? 1 })

const filterQuery = (f: MonitoringSearch) => ({
  status: f.status,
  platform: f.platform,
  account: f.account,
  range: f.range ?? defaultRange(),
  q: f.q?.trim().slice(0, MONITORING_SEARCH_MAX) || undefined,
})

export const jobsQueryOptions = (search: MonitoringSearch) => {
  const f = normalize(search)
  return queryOptions({
    queryKey: ['monitoring', 'list', f],
    queryFn: () => apiRequest<JobsPage>('/api/monitoring/jobs', { query: { ...filterQuery(f), page: f.page, grouped: f.grouped } }),
  })
}

export const jobDetailQueryOptions = (jobId: string) =>
  queryOptions({
    queryKey: ['monitoring', 'job', jobId],
    queryFn: () => apiRequest<JobDetail>(`/api/monitoring/jobs/${encodeURIComponent(jobId)}`),
    // "No publishing job with id …" is an answer, not a transient failure.
    retry: (count, error) => !isApiError(error, 404) && !isApiError(error, 400) && count < 1,
  })

/** Unresolved failed targets across all posts — the sidebar "Post Monitoring" badge. Shares the `monitoring` key so retries/cancels refresh it. */
export const failedJobsCountQueryOptions = queryOptions({
  queryKey: ['monitoring', 'failed-count'],
  queryFn: async () => (await apiRequest<FailedCount>('/api/monitoring/jobs/failed-count')).count,
})

/** CSV of every target matching the current filters (all pages), built by the server. Resolves with the row count. */
export async function exportJobsCsv(search: MonitoringSearch) {
  const { blob, total, filename } = await apiDownload('/api/monitoring/jobs/export', filterQuery(search))
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: filename === 'download' ? MONITORING_CSV_FILENAME : filename })
  a.click()
  URL.revokeObjectURL(url)
  return total
}

/* ── Mutations: retry / cancel / undo (optimistic) ─────────────────── */

type Change = { id: string; from: PublishStatus; to: JobTarget }

function nextTarget(t: JobTarget, action: 'retry' | 'cancel' | 'restore'): JobTarget | null {
  if (action === 'retry') return t.status === 'failed' ? { ...t, status: 'processing', progress: 0, retried: true } : null
  if (action === 'cancel') return ['scheduled', 'processing', 'failed'].includes(t.status) ? { ...t, status: 'cancelled', cancelledFrom: t.status, progress: undefined } : null
  return t.status === 'cancelled' && t.cancelledFrom ? { ...t, status: t.cancelledFrom, cancelledFrom: undefined } : null
}

function patchPost(post: JobPost, ids: Set<string>, action: 'retry' | 'cancel' | 'restore', changes?: Change[]): JobPost {
  if (!post.targets.some((t) => ids.has(t.id))) return post
  return {
    ...post,
    targets: post.targets.map((t) => {
      if (!ids.has(t.id)) return t
      const next = nextTarget(t, action)
      if (!next) return t
      changes?.push({ id: t.id, from: t.status, to: next })
      return next
    }),
  }
}

/** Applies the change to every cached list page and drawer, adjusting the tab counts. */
function applyOptimistic(qc: QueryClient, ids: Set<string>, action: 'retry' | 'cancel' | 'restore') {
  qc.setQueriesData<JobsPage>({ queryKey: ['monitoring', 'list'] }, (old) => {
    if (!old) return old
    const changes: Change[] = []
    const seen = new Set<string>()
    const patch = (p: JobPost) => {
      const out = patchPost(p, ids, action, seen.has(p.id) ? undefined : changes)
      seen.add(p.id)
      return out
    }
    const posts = old.posts.map(patch)
    const cache = new Map<string, JobPost>()
    const rows = old.rows.map((r) => {
      const post = cache.get(r.post.id) ?? patch(r.post)
      cache.set(r.post.id, post)
      return { ...r, post }
    })
    const counts = { ...old.counts }
    for (const c of changes) {
      counts[c.from] = Math.max(0, counts[c.from] - 1)
      counts[c.to.status] += 1
    }
    return { ...old, posts, rows, counts }
  })
  qc.setQueriesData<JobDetail>({ queryKey: ['monitoring', 'job'] }, (old) => (old ? { ...old, post: patchPost(old.post, ids, action) } : old))
}

/** Target actions change counts shown elsewhere: the sidebar badge (session), Overview and Calendar (DESIGN §10.3). */
function invalidateAfterAction(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ['monitoring'] }),
    qc.invalidateQueries({ queryKey: ['overview'] }),
    qc.invalidateQueries({ queryKey: ['calendar'] }),
    qc.invalidateQueries({ queryKey: ['session'] }),
  ])
}

const postAction = (action: 'retry' | 'cancel' | 'restore', ids: string[]) => apiRequest<Outcome>(`/api/monitoring/jobs/${action}`, { method: 'POST', json: { ids } })

function useTargetAction(action: 'retry' | 'cancel') {
  const qc = useQueryClient()
  const restore = useRestore()
  return useMutation({
    mutationFn: (ids: string[]) => postAction(action, ids),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ['monitoring'] })
      const snapshots = [...qc.getQueriesData({ queryKey: ['monitoring', 'list'] }), ...qc.getQueriesData({ queryKey: ['monitoring', 'job'] })]
      applyOptimistic(qc, new Set(ids), action)
      return { snapshots }
    },
    onError: (_err, _ids, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data))
      toast.error('Something went wrong', { description: 'Please try again.', duration: Infinity })
    },
    onSuccess: ({ changed }) => {
      if (changed.length === 0) return
      const one = changed.length === 1 ? changed[0] : null
      const platform = one ? PLATFORM_LABEL[one.platform] : ''
      if (action === 'retry') {
        toast.success('Retry queued', { description: one ? `${one.title} will be re-sent to ${platform}.` : `${changed.length} failed targets will be re-sent.` })
      } else {
        toast.success(one ? 'Target cancelled' : `${changed.length} targets cancelled`, {
          description: one ? `${one.title} won’t be published to ${platform}.` : 'They won’t be published. Other targets aren’t affected.',
          action: { label: 'Undo', onClick: () => restore.mutate(changed.map((c) => c.id)) },
        })
      }
    },
    onSettled: () => invalidateAfterAction(qc),
  })
}

function useRestore() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) => postAction('restore', ids),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ['monitoring'] })
      applyOptimistic(qc, new Set(ids), 'restore')
    },
    onSuccess: (_d, ids) => toast.success(ids.length === 1 ? 'Target restored' : `${ids.length} targets restored`),
    onSettled: () => invalidateAfterAction(qc),
  })
}

/** Re-send failed targets. Optimistically flips them to Processing and moves the Failed count. */
export const useRetryTargets = () => useTargetAction('retry')

/** Cancel scheduled / processing / failed targets (with Undo in the toast). */
export const useCancelTargets = () => useTargetAction('cancel')

export const failedIds = (targets: JobTarget[]) => targets.filter((t) => t.status === 'failed').map((t) => t.id)
export const cancellableIds = (targets: JobTarget[]) => targets.filter((t) => t.status === 'scheduled' || t.status === 'processing').map((t) => t.id)
