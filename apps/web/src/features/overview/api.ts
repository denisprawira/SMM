import type { Outcome } from '@smm/shared'
import { OVERVIEW_RANGES, type AttentionItem, type OverviewData, type OverviewRange, type PostSummary, type RecentPost, type TrendPoint } from '@smm/shared/overview'
import { queryOptions, useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { openConsentWindow, ReconnectFailedError, runReconnect } from '@/features/accounts/api'
import { analyticsMetaQueryOptions, type AnalyticsMeta } from '@/features/analytics/api'
import { useSession } from '@/features/session/api'
import { apiRequest } from '@/lib/api'

export { OVERVIEW_RANGES }
export type { AttentionItem, OverviewData, OverviewRange, PostSummary, RecentPost, TrendPoint }
export type OverviewSearch = { range?: OverviewRange; account?: string }

/* ── Account filter (`GET /api/analytics/meta`, same groups as Analytics) ── */

export type AccountOption = { value: string; label: string }
const ALL_ACCOUNTS: AccountOption = { value: 'all', label: 'All accounts' }

export const accountOptions = (meta: AnalyticsMeta): AccountOption[] => [ALL_ACCOUNTS, ...meta.accounts.map((a) => ({ value: a.value, label: a.label }))]

/** `true` when `account` is a group the API knows (the route loader redirects unknown ones to "All accounts"). */
export const isKnownAccount = (account: string, meta: AnalyticsMeta) => meta.accounts.some((a) => a.value === account)

/** "All accounts" + the analytics account groups. Prefetched by the route loader, so this never suspends. */
export function useAccountOptions(): AccountOption[] {
  return accountOptions(useSuspenseQuery(analyticsMetaQueryOptions).data)
}

/* ── Queries & mutations ───────────────────────────────────────────── */

export const overviewQueryOptions = ({ range = '30d', account = 'all' }: OverviewSearch) =>
  queryOptions({
    queryKey: ['overview', { range, account }],
    queryFn: () => apiRequest<OverviewData>('/api/overview', { query: { range, account } }),
  })

/** Screens whose figures a retry or reconnect changes (DESIGN §10.3). */
const RELATED_KEYS = [['overview'], ['monitoring'], ['accounts'], ['create-post', 'accounts'], ['calendar'], ['session'], ['settings', 'integrations']] as const

const ACTION_COPY: Record<AttentionItem['action'], { title: string; description: (item: AttentionItem) => string }> = {
  retry: { title: 'Retry queued', description: (i) => `${i.title} will be re-sent to ${i.context.split(' · ')[0]}.` },
  details: { title: 'Opened in Post Monitoring', description: (i) => i.reason },
  reconnect: { title: 'Account reconnected', description: (i) => `${i.title} is publishing again.` },
}

/** The consent window of a reconnect is opened in the click handler and travels with the variables. */
type ResolveVariables = AttentionItem & { popup?: Window | null }

/** Retry: the failed target goes back to processing (`POST /api/monitoring/jobs/retry`). */
async function retryTarget(id: string) {
  const outcome = await apiRequest<Outcome>('/api/monitoring/jobs/retry', { method: 'POST', json: { ids: [id] } })
  // Not retried (already resolved elsewhere, or not one of the caller's accounts): report it instead of a false success.
  if (!outcome.changed.some((c) => c.id === id)) throw new Error('The job was not retried')
}

/**
 * Retry / Reconnect from the "Needs attention" list. Optimistically removes the row; Retry re-queues the failed target,
 * Reconnect re-runs the account's OAuth (`runReconnect`, the same flow as the Accounts page).
 */
export function useResolveAttention() {
  const queryClient = useQueryClient()
  const { providerMode } = useSession()
  const mutation = useMutation({
    mutationFn: async ({ popup = null, ...item }: ResolveVariables): Promise<AttentionItem> => {
      if (item.action === 'retry') await retryTarget(item.id)
      else if (item.action === 'reconnect') await runReconnect([item.id], popup)
      return item
    },
    onMutate: async (item) => {
      await queryClient.cancelQueries({ queryKey: ['overview'] })
      const snapshots = queryClient.getQueriesData<OverviewData>({ queryKey: ['overview'] })
      queryClient.setQueriesData<OverviewData>({ queryKey: ['overview'] }, (old) =>
        old ? { ...old, attention: old.attention.filter((a) => a.id !== item.id) } : old,
      )
      return { snapshots }
    },
    onError: (err, _item, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => queryClient.setQueryData(key, data))
      // Closing the consent window is not an error worth a toast (the server already put the account back).
      if (err instanceof ReconnectFailedError && err.cancelled) return
      toast.error('Something went wrong', { description: 'Please try again.', duration: Infinity })
    },
    onSuccess: (item) => {
      const copy = ACTION_COPY[item.action]
      toast.success(copy.title, { description: copy.description(item) })
    },
    onSettled: () => Promise.all(RELATED_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  })
  const mutate = (item: AttentionItem) => mutation.mutate({ ...item, popup: item.action === 'reconnect' ? openConsentWindow(providerMode) : null })
  return { ...mutation, mutate }
}
