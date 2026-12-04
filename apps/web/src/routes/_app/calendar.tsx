import { createFileRoute } from '@tanstack/react-router'
import {
  CALENDAR_PLATFORMS,
  CALENDAR_STATUSES,
  CALENDAR_VIEWS,
  calendarToday,
  calendarQueryOptions,
  type CalendarSearch,
  type CalendarStatus,
  type CalendarView,
} from '@/features/calendar/api'
import { CalendarPage } from '@/features/calendar/calendar-page'
import { isDateKey, monthKeyOf } from '@/features/calendar/date-utils'
import { accountsQueryOptions } from '@/features/accounts/api'
import { sessionQueryOptions } from '@/features/session/api'
import type { Platform } from '@/lib/types'

const oneOf = <T extends string>(list: readonly T[], value: unknown) => (list.includes(value as T) ? (value as T) : undefined)

export const Route = createFileRoute('/_app/calendar')({
  validateSearch: (search: Record<string, unknown>): CalendarSearch => ({
    view: oneOf<CalendarView>(CALENDAR_VIEWS, search.view),
    date: isDateKey(search.date) && search.date !== calendarToday() ? search.date : undefined,
    platform: oneOf<Platform>(CALENDAR_PLATFORMS, search.platform),
    status: oneOf<CalendarStatus>(CALENDAR_STATUSES, search.status),
    account: typeof search.account === 'string' && search.account.startsWith('acc_') ? search.account : undefined,
    post: typeof search.post === 'string' && search.post ? search.post : undefined,
  }),
  loaderDeps: ({ search }) => ({ month: monthKeyOf(search.date ?? calendarToday()) }),
  loader: async ({ context, deps }) => {
    await context.queryClient.ensureQueryData(sessionQueryOptions)
    return Promise.all([
      context.queryClient.ensureQueryData(accountsQueryOptions),
      context.queryClient.ensureQueryData(calendarQueryOptions(deps.month)),
    ])
  },
  head: () => ({ meta: [{ title: 'Publishing Calendar · Relay' }] }),
  component: CalendarPage,
})
