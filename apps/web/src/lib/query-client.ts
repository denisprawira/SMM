import { QueryCache, QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError } from './api'

/**
 * App-wide query errors that need the user, whichever page hit them. Google Drive's sign-in expired or was revoked
 * (`DRIVE_REAUTH_REQUIRED`): queries keep showing their last data, so without this the error stays invisible.
 */
function onQueryError(error: Error) {
  if (error instanceof ApiError && error.code === 'DRIVE_REAUTH_REQUIRED') {
    toast.error('Google Drive needs to be reconnected', {
      id: 'drive-reauth',
      description: 'Your Drive files can’t load, and scheduled posts that use them can’t publish, until you reconnect.',
      duration: Infinity,
      action: { label: 'Reconnect', onClick: () => window.location.assign('/settings/integrations/drive') },
    })
  }
}

export function createQueryClient() {
  return new QueryClient({
    queryCache: new QueryCache({ onError: onQueryError }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: 1,
      },
    },
  })
}
