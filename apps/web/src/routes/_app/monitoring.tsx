import { createFileRoute } from '@tanstack/react-router'
import { jobsQueryOptions, monitoringAccountsQueryOptions, parseMonitoringSearch } from '@/features/monitoring/api'
import { MonitoringPage } from '@/features/monitoring/monitoring-page'

/** Post Monitoring. Status tab, filters, search, grouping and page live in the URL; `/monitoring/$jobId` opens the job drawer. */
export const Route = createFileRoute('/_app/monitoring')({
  validateSearch: parseMonitoringSearch,
  loaderDeps: ({ search }) => search,
  loader: async ({ context, deps }) => {
    // The account filter options load alongside the list; a failure there never blocks the page.
    const [jobs] = await Promise.all([context.queryClient.ensureQueryData(jobsQueryOptions(deps)), context.queryClient.prefetchQuery(monitoringAccountsQueryOptions)])
    return jobs
  },
  head: () => ({ meta: [{ title: 'Post Monitoring · Relay' }] }),
  component: MonitoringPage,
})
