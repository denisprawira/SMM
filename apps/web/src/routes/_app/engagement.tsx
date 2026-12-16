import { createFileRoute } from '@tanstack/react-router'
import { overviewQueryOptions, parseEngagementSearch } from '@/features/engagement/api'
import { EngagementPage, EngagementPending } from '@/features/engagement/engagement-page'

/** Engagement: views and comments per account and post, with inline replies. Filters live in the URL. */
export const Route = createFileRoute('/_app/engagement')({
  validateSearch: parseEngagementSearch,
  loaderDeps: ({ search: { account, sort, pq } }) => ({ account, sort, pq }),
  loader: ({ context, deps }) => context.queryClient.ensureQueryData(overviewQueryOptions(deps)),
  head: () => ({ meta: [{ title: 'Engagement · Relay' }] }),
  pendingMs: 150,
  pendingMinMs: 300,
  pendingComponent: EngagementPending,
  component: EngagementPage,
})
