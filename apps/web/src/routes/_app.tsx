import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/layout/app-shell'
import { sessionQueryOptions } from '@/features/session/api'
import { isApiError } from '@/lib/api'

/** Pathless layout: sidebar / rail / bottom nav around every app page. Needs a session (401 → /sign-in). */
export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    try {
      await context.queryClient.ensureQueryData(sessionQueryOptions)
    } catch (error) {
      if (isApiError(error, 401)) throw redirect({ to: '/sign-in', search: { redirect: location.href } })
      throw error
    }
  },
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
})
