import { addDaysIso, type Platform } from '@smm/shared'
import { ANALYTICS_MAX_RANGE_DAYS, analyticsDataStart, type AnalyticsData, type AnalyticsFilters, type AnalyticsMeta, type BestTime, type RefreshResult, type RetrySyncResult } from '@smm/shared/analytics'
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiRequest } from '@/lib/api'
import { appToday } from '@/lib/clock'
import { PLATFORM_LABEL } from '@/lib/types'

export type { AnalyticsData, AnalyticsFilters, AnalyticsMeta, BestTime, ContentRow, DailyPoint, Metric, PlatformRow, RefreshResult, SyncStatus } from '@smm/shared/analytics'

/* ── URL state ─────────────────────────────────────────────────────── */

export const ANALYTICS_RANGES = ['7d', '30d', '90d', 'custom'] as const
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number]
export const PLATFORMS: Platform[] = ['tiktok', 'instagram', 'youtube', 'facebook']
export const SORT_KEYS = ['views', 'engRate', 'likes', 'comments', 'shares'] as const
export type SortKey = (typeof SORT_KEYS)[number]
export const SORT_LABEL: Record<SortKey, string> = { views: 'Views', engRate: 'Eng. rate', likes: 'Likes', comments: 'Comments', shares: 'Shares' }

/** Everything optional; defaults (30d, all platforms, all accounts, sort by views) are omitted from the URL. */
export type AnalyticsSearch = {
  range?: AnalyticsRange
  /** ISO dates (yyyy-mm-dd), only with `range=custom`. */
  from?: string
  to?: string
  platform?: Platform
  account?: string
  sort?: SortKey
}

/* ── Data window & account filter options (`GET /api/analytics/meta`) ── */

/** The picker exposes the last 90 days of the 180-day history. */
export const MAX_RANGE_DAYS = ANALYTICS_MAX_RANGE_DAYS

export const analyticsMetaQueryOptions = queryOptions({
  queryKey: ['analytics', 'meta'],
  queryFn: () => apiRequest<AnalyticsMeta>('/api/analytics/meta'),
  staleTime: 5 * 60_000,
})

/** Until the meta query resolves (route pending UI only): the last 90 days up to today, no account options. */
function fallbackMeta(): AnalyticsMeta {
  const dataEnd = appToday()
  return { dataStart: analyticsDataStart(dataEnd), dataEnd, maxRangeDays: MAX_RANGE_DAYS, historyDays: 180, accounts: [] }
}

/** Data window + account options. The route loader prefetches it, so the page never waits on it. */
export function useAnalyticsMeta(): AnalyticsMeta {
  return useQuery(analyticsMetaQueryOptions).data ?? fallbackMeta()
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/
export const isIsoDay = (iso: string) => ISO_RE.test(iso) && !Number.isNaN(Date.parse(iso))
export const isSelectableDay = (iso: string, meta: AnalyticsMeta) => isIsoDay(iso) && iso >= meta.dataStart && iso <= meta.dataEnd

const PRESET_DAYS: Record<Exclude<AnalyticsRange, 'custom'>, number> = { '7d': 7, '30d': 30, '90d': 90 }

/** Resolves URL search → concrete server filters. Invalid custom ranges fall back to 30 days. */
export function resolveFilters(search: AnalyticsSearch, meta: AnalyticsMeta): AnalyticsFilters {
  const platform = search.platform ?? 'all'
  const account = search.account ?? 'all'
  const range = search.range ?? '30d'
  if (range === 'custom' && search.from && search.to) return { from: search.from, to: search.to, platform, account }
  const days = PRESET_DAYS[range === 'custom' ? '30d' : range]
  return { from: addDaysIso(meta.dataEnd, -(days - 1)), to: meta.dataEnd, platform, account }
}

function validCustomRange(meta: AnalyticsMeta, from?: string, to?: string) {
  if (!from || !to || !isSelectableDay(from, meta) || !isSelectableDay(to, meta) || from > to) return false
  return (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 <= MAX_RANGE_DAYS
}

/** Drops what the data doesn't support: unknown accounts, custom ranges outside the selectable window. */
export function canonicalSearch(search: AnalyticsSearch, meta: AnalyticsMeta): AnalyticsSearch {
  const custom = search.range === 'custom' && validCustomRange(meta, search.from, search.to)
  return {
    ...search,
    range: search.range === 'custom' && !custom ? undefined : search.range,
    from: custom ? search.from : undefined,
    to: custom ? search.to : undefined,
    account: search.account && meta.accounts.some((a) => a.value === search.account) ? search.account : undefined,
  }
}

export const accountLabel = (value: string, meta: AnalyticsMeta) => meta.accounts.find((a) => a.value === value)?.label ?? 'All accounts'
export const accountPlatforms = (value: string, meta: AnalyticsMeta): Platform[] => {
  const account = meta.accounts.find((a) => a.value === value)
  return account ? PLATFORMS.filter((p) => account.platforms.includes(p)) : PLATFORMS
}

/* ── Queries & mutations ───────────────────────────────────────────── */

export const analyticsQueryOptions = (filters: AnalyticsFilters) =>
  queryOptions({
    queryKey: ['analytics', filters],
    // Aggregates come from each platform's API, so this is the slowest page to load.
    queryFn: () => apiRequest<AnalyticsData>('/api/analytics', { query: filters }),
  })

/** "Best times from your analytics" (`GET /api/analytics/best-times`, #13): upcoming slots, workspace time zone. */
export const bestTimesQueryOptions = (limit = 3) =>
  queryOptions({
    queryKey: ['analytics', 'best-times', limit],
    queryFn: () => apiRequest<BestTime[]>('/api/analytics/best-times', { query: { limit } }),
    staleTime: 5 * 60_000,
  })

/** "Data refreshed …" → re-sync every connected platform. */
export function useRefreshAnalytics() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: ['analytics', 'refresh'],
    mutationFn: () => apiRequest<RefreshResult>('/api/analytics/refresh', { method: 'POST' }),
    onSuccess: ({ failed }) => {
      const ok = PLATFORMS.filter((p) => !failed.includes(p)).map((p) => PLATFORM_LABEL[p])
      toast.success('Analytics refreshed', {
        description: failed.length ? `${listFormat(ok)} are up to date.` : 'All platforms are up to date.',
      })
    },
    onError: () => toast.error('Couldn’t refresh analytics', { description: 'Please try again.', duration: Infinity }),
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['analytics'] }), queryClient.invalidateQueries({ queryKey: ['overview'] })]),
  })
}

/** API error card → "Try again" for one platform. */
export function useRetryPlatformSync() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: ['analytics', 'retry'],
    mutationFn: async (platform: Platform) => (await apiRequest<RetrySyncResult>(`/api/analytics/sync/${platform}/retry`, { method: 'POST' })).platform,
    onSuccess: (platform) => toast.success(`${PLATFORM_LABEL[platform]} analytics synced`, { description: 'All platforms are up to date.' }),
    onError: (_err, platform) => toast.error(`Couldn’t reach ${PLATFORM_LABEL[platform]}`, { description: 'Please try again.', duration: Infinity }),
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['analytics'] }), queryClient.invalidateQueries({ queryKey: ['overview'] })]),
  })
}

export const listFormat = (items: string[]) => new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' }).format(items)
