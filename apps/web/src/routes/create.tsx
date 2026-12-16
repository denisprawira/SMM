import { createFileRoute } from '@tanstack/react-router'
import { accountsQueryOptions, draftQueryOptions, driveFilesQueryOptions } from '@/features/create-post/api'
import { CreatePostLayout } from '@/features/create-post/flow-layout'
import { draftStore } from '@/features/create-post/draft-store'
import { sessionQueryOptions } from '@/features/session/api'

/** Full-screen Create Post flow (no app sidebar); each step is a child route. */
export const Route = createFileRoute('/create')({
  loader: async ({ context }) => {
    const [, , , draft] = await Promise.all([
      context.queryClient.ensureQueryData(sessionQueryOptions),
      context.queryClient.ensureQueryData(driveFilesQueryOptions),
      context.queryClient.ensureQueryData(accountsQueryOptions),
      context.queryClient.ensureQueryData(draftQueryOptions),
    ])
    draftStore.start(draft)
  },
  head: () => ({ meta: [{ title: 'Create post · Relay' }] }),
  component: CreatePostLayout,
})
