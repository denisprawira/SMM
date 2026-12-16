import { createFileRoute, redirect } from '@tanstack/react-router'
import { analyticsMetaQueryOptions } from '@/features/analytics/api'
import { isKnownAccount, OVERVIEW_RANGES, overviewQueryOptions, type OverviewRange, type OverviewSearch } from '@/features/overview/api'
import { OverviewPage } from '@/features/overview/overview-page'

export const Route = createFileRoute('/_app/')({
  // Shape checks only. Whether an account group exists depends on the data (`GET /api/analytics/meta`), so the loader
  // checks it and drops an unknown one (the API would answer 400 "Unknown account filter.").
  validateSearch: (search: Record<string, unknown>): OverviewSearch => ({
    range: OVERVIEW_RANGES.includes(search.range as OverviewRange) ? (search.range as OverviewRange) : undefined,
    account: typeof search.account === 'string' && search.account !== 'all' ? search.account : undefined,
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ context, deps }) => {
    const meta = await context.queryClient.ensureQueryData(analyticsMetaQueryOptions)
    if (deps.account && !isKnownAccount(deps.account, meta)) {
      throw redirect({ from: '/', to: '/', search: (prev) => ({ ...prev, account: undefined }), replace: true })
    }
    await context.queryClient.ensureQueryData(overviewQueryOptions(deps))
  },
  head: () => ({ meta: [{ title: 'Overview · Relay' }] }),
  component: OverviewPage,
})
