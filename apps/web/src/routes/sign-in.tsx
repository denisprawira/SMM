import { createFileRoute } from '@tanstack/react-router'
import { SignInPage } from '@/features/session/sign-in-page'

type SignInSearch = { redirect?: string; error?: string }

/** Same-origin path only; anything else falls back to the Overview. */
function safeRedirect(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return undefined
  return value
}

/** Public sign-in page (outside the `_app` layout); `_app` redirects here on 401. */
export const Route = createFileRoute('/sign-in')({
  validateSearch: (search: Record<string, unknown>): SignInSearch => ({
    redirect: safeRedirect(search.redirect),
    error: typeof search.error === 'string' ? search.error : undefined,
  }),
  head: () => ({ meta: [{ title: 'Sign in · Relay' }] }),
  component: function SignInRoute() {
    return <SignInPage {...Route.useSearch()} />
  },
})
