import { createFileRoute, redirect } from '@tanstack/react-router'
import {
  ANALYTICS_RANGES,
  analyticsMetaQueryOptions,
  analyticsQueryOptions,
  canonicalSearch,
  isIsoDay,
  PLATFORMS,
  resolveFilters,
  SORT_KEYS,
  type AnalyticsRange,
  type AnalyticsSearch,
  type SortKey,
} from '@/features/analytics/api'
import { AnalyticsPage, AnalyticsPending } from '@/features/analytics/analytics-page'
import type { Platform } from '@/lib/types'

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

export const Route = createFileRoute('/_app/analytics')({
  // Shape checks only. Whether an account exists or a day is selectable depends on the data (`GET /api/analytics/meta`),
  // so the loader checks that and redirects to the canonical search.
  validateSearch: (search: Record<string, unknown>): AnalyticsSearch => {
    const range = str(search.range) as AnalyticsRange | undefined
    const from = str(search.from)
    const to = str(search.to)
    const custom = range === 'custom' && !!from && !!to && isIsoDay(from) && isIsoDay(to)
    const platform = str(search.platform) as Platform | undefined
    const account = str(search.account)
    const sort = str(search.sort) as SortKey | undefined
    return {
      range: range && ANALYTICS_RANGES.includes(range) && range !== '30d' && (range !== 'custom' || custom) ? range : undefined,
      from: custom ? from : undefined,
      to: custom ? to : undefined,
      platform: platform && PLATFORMS.includes(platform) ? platform : undefined,
      account: account && /^[A-Za-z0-9._-]{1,64}$/.test(account) ? account : undefined,
      sort: sort && SORT_KEYS.includes(sort) && sort !== 'views' ? sort : undefined,
    }
  },
  // Sorting is client-side, so only the server filters are loader deps.
  loaderDeps: ({ search: { range, from, to, platform, account } }) => ({ range, from, to, platform, account }),
  loader: async ({ context, deps }) => {
    const meta = await context.queryClient.ensureQueryData(analyticsMetaQueryOptions)
    const canonical = canonicalSearch(deps, meta)
    if (canonical.range !== deps.range || canonical.from !== deps.from || canonical.to !== deps.to || canonical.account !== deps.account) {
      throw redirect({
        from: '/analytics',
        to: '/analytics',
        search: (prev) => ({ ...prev, range: canonical.range, from: canonical.from, to: canonical.to, account: canonical.account }),
        replace: true,
      })
    }
    await context.queryClient.ensureQueryData(analyticsQueryOptions(resolveFilters(canonical, meta)))
  },
  head: () => ({ meta: [{ title: 'Analytics · Relay' }] }),
  pendingMs: 150,
  pendingMinMs: 400,
  pendingComponent: AnalyticsPending,
  component: AnalyticsPage,
})
