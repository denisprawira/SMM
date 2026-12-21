import type { Health } from '@smm/shared'
import { useQuery } from '@tanstack/react-query'
import { CircleAlert, LogIn, UserRound } from 'lucide-react'
import { RelayLogo } from '@/components/brand'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { apiRequest } from '@/lib/api'

const ERRORS: Record<string, string> = {
  no_workspace: 'That Google account isn’t a member of a Relay workspace. Ask a workspace admin for an invite.',
  denied: 'Google sign-in was cancelled.',
  invalid_state: 'That sign-in link expired. Try again.',
  google_failed: 'Google sign-in failed. Try again in a moment.',
  google_not_configured: 'Google sign-in isn’t configured on this server.',
}

/** `/sign-in`: Google sign-in, plus "Continue as Maya Rahman" when the API runs in sandbox mode. */
export function SignInPage({ redirect, error }: { redirect?: string; error?: string }) {

  const health = useQuery({ queryKey: ['health'], queryFn: () => apiRequest<Health>('/api/health'), retry: false, staleTime: 60_000 })
  const params = new URLSearchParams({ redirect: redirect ?? '/' })
  const message = error ? (ERRORS[error] ?? 'Sign-in failed. Try again.') : null

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas p-4">
      <div className="flex w-full max-w-sm flex-col gap-6 rounded-xl border bg-card p-6 shadow-xs sm:p-8">
        <div className="flex flex-col items-center gap-3 text-center">
          <RelayLogo size={40} />
          <div className="flex flex-col gap-1">
            <h1 className="text-h2 text-foreground">Sign in to Relay</h1>
            <p className="text-body-sm text-muted-foreground">Schedule from Google Drive to every platform.</p>
          </div>
        </div>

        {message && (
          <Alert variant="destructive">
            <CircleAlert aria-hidden />
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-col gap-2">
          <Button asChild size="lg" className="w-full">
            <a href={`/api/auth/google/start?${params}`}>
              <LogIn aria-hidden />
              Continue with Google
            </a>
          </Button>
          {health.data?.providerMode === 'sandbox' && (
            <Button asChild size="lg" variant="neutral" className="w-full">
              <a href={`/api/auth/dev-login?${params}`}>
                <UserRound aria-hidden />
                Continue as Maya Rahman
              </a>
            </Button>
          )}
        </div>

        {health.data?.providerMode === 'sandbox' && <p className="text-center text-caption text-muted-foreground">Sandbox mode — no real accounts are contacted.</p>}
      </div>
    </main>
  )
}
