import type { Session } from '@smm/shared'
import { queryOptions, useSuspenseQuery } from '@tanstack/react-query'
import { apiRequest } from '@/lib/api'
import { setServerClock, setWorkspaceWeekStart } from '@/lib/clock'

export type { Session } from '@smm/shared'

export const sessionQueryOptions = queryOptions({
  queryKey: ['session'],
  queryFn: async () => {
    const session = await apiRequest<Session>('/api/session')
    setServerClock(session.clock)
    setWorkspaceWeekStart(session.workspace.weekStart)
    return session
  },
  staleTime: 5 * 60_000,
  // A 401 is answered by the route guard (redirect to /sign-in), not by retrying.
  retry: false,
})

/** Session is loaded by the `_app` layout route, so this never suspends inside it. */
export function useSession() {
  return useSuspenseQuery(sessionQueryOptions).data
}
