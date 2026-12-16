import { createFileRoute } from '@tanstack/react-router'
import { driveFoldersQueryOptions, driveQueryOptions } from '@/features/drive/api'
import { DrivePage } from '@/features/drive/drive-page'

export const Route = createFileRoute('/_app/settings/integrations/drive')({
  loader: async ({ context }) => {
    const drive = await context.queryClient.ensureQueryData(driveQueryOptions)
    // Change-folder options (the dialog opens from the Content folder card).
    if (drive.connected) await context.queryClient.ensureQueryData(driveFoldersQueryOptions)
  },
  head: () => ({ meta: [{ title: 'Google Drive · Settings · Relay' }] }),
  component: DrivePage,
})
