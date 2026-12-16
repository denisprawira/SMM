import { createFileRoute } from '@tanstack/react-router'
import { driveFoldersQueryOptions, driveQueryOptions } from '@/features/drive/api'
import { libraryFilesQueryOptions, validateLibrarySearch } from '@/features/library/api'
import { LibraryPending } from '@/features/library/components/library-states'
import { LibraryPage } from '@/features/library/library-page'

export const Route = createFileRoute('/_app/library')({
  // Search, filters, sort and view live in the URL; filtering is client-side over the indexed listing.
  validateSearch: validateLibrarySearch,
  loader: async ({ context }) => {
    const drive = await context.queryClient.ensureQueryData(driveQueryOptions)
    if (drive.connected) {
      // Folder tree: file locations in previews and the Change-folder options.
      await Promise.all([context.queryClient.ensureQueryData(libraryFilesQueryOptions(drive.folderId)), context.queryClient.ensureQueryData(driveFoldersQueryOptions)])
    }
  },
  pendingComponent: LibraryPending,
  pendingMs: 150,
  pendingMinMs: 400,
  head: () => ({ meta: [{ title: 'Content Library · Relay' }] }),
  component: LibraryPage,
})
