import { createFileRoute, redirect } from '@tanstack/react-router'
import { driveFilesByIdsQueryOptions, driveFoldersQueryOptions, driveListingQueryOptions, driveQueryOptions } from '@/features/drive/api'
import { BrowseDriveDialog, DEFAULT_BROWSE_FOLDER } from '@/features/library/browse/browse-dialog'
import { getLibrarySelection } from '@/features/library/selection'
import { isApiError } from '@/lib/api'

/** Drive browser modal, rendered into the Library's <Outlet/>. `folder` = Drive folder id or shared / recent / starred. */
export const Route = createFileRoute('/_app/library/browse')({
  validateSearch: (search: Record<string, unknown>): { folder?: string } => ({
    folder: typeof search.folder === 'string' && search.folder !== DEFAULT_BROWSE_FOLDER ? search.folder : undefined,
  }),
  loaderDeps: ({ search }) => ({ folder: search.folder ?? DEFAULT_BROWSE_FOLDER }),
  loader: async ({ context, deps }) => {
    const drive = await context.queryClient.ensureQueryData(driveQueryOptions)
    if (!drive.connected) throw redirect({ to: '/library' })
    const listing = context.queryClient.ensureQueryData(driveListingQueryOptions(deps.folder)).catch((e: unknown) => {
      // A folder that left the index (or a mistyped id) opens the default folder instead.
      if (isApiError(e, 404) && deps.folder !== DEFAULT_BROWSE_FOLDER) throw redirect({ from: '/library/browse', to: '/library/browse', search: (prev) => ({ ...prev, folder: undefined }), replace: true })
      throw e
    })
    await Promise.all([
      listing,
      context.queryClient.ensureQueryData(driveFoldersQueryOptions),
      // Sizes of the Library selection the dialog opens with ("3 selected · 1.04 GB").
      context.queryClient.ensureQueryData(driveFilesByIdsQueryOptions(getLibrarySelection())),
    ])
  },
  pendingComponent: () => null,
  head: () => ({ meta: [{ title: 'Browse Google Drive · Relay' }] }),
  component: BrowseDriveDialog,
})
