import { Trash2 } from 'lucide-react'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { PLATFORM_LABEL } from '@/lib/types'
import { CalendarActionsContext, type CalendarActions } from '../actions-context'
import { useDeleteEverywhere, useDeletePost, useRetryPost, type CalendarEntry, type CalendarPost } from '../api'
import { RescheduleDialog } from './schedule-form'

/** Owns the Reschedule dialog, the delete confirmation and retry, for every view. */
export function CalendarActionsProvider({ posts, children }: { posts: CalendarPost[]; children: ReactNode }) {
  const [rescheduling, setRescheduling] = useState<CalendarEntry | null>(null)
  const [deleting, setDeleting] = useState<CalendarPost | null>(null)
  const [everywhere, setEverywhere] = useState(true)
  const inFlight = useRef(new Set<string>())
  const del = useDeletePost()
  const delEverywhere = useDeleteEverywhere()
  const retry = useRetryPost()

  const byId = useMemo(() => new Map(posts.map((p) => [p.id, p])), [posts])
  const value: CalendarActions = {
    getPost: (id) => byId.get(id),
    reschedule: setRescheduling,
    remove: (post) => {
      setEverywhere(true)
      setDeleting(byId.get(post.id) ?? post)
    },
    retry: (post) => retry.mutate(byId.get(post.id) ?? post),
    isRetrying: (id) => retry.isPending && retry.variables?.id === id,
  }

  const n = deleting?.targets.length ?? 0
  const live = deleting?.targets.filter((t) => t.status === 'published') ?? []
  const livePlatforms = [...new Set(live.map((t) => t.platform))]
  const liveNames = livePlatforms.map((p) => PLATFORM_LABEL[p]).join(', ')
  const fromPlatforms = live.length > 0 && everywhere
  // The button stays clickable while the dialog animates out: one request per post, however many clicks.
  const confirmDelete = () => {
    const post = deleting
    setDeleting(null)
    if (!post || inFlight.current.has(post.id)) return
    inFlight.current.add(post.id)
    const done = { onSettled: () => inFlight.current.delete(post.id) }
    if (fromPlatforms) delEverywhere.mutate(post, done)
    else del.mutate(post, done)
  }
  return (
    <CalendarActionsContext.Provider value={value}>
      {children}
      <RescheduleDialog entry={rescheduling} onOpenChange={(open) => !open && setRescheduling(null)} />
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent className="sm:max-w-[440px]">
          <AlertDialogHeader>
            <AlertDialogMedia>
              <Trash2 />
            </AlertDialogMedia>
            <AlertDialogTitle>Delete this post?</AlertDialogTitle>
            <AlertDialogDescription>
              {fromPlatforms
                ? `“${deleting?.title}” will be deleted from ${liveNames} and removed from Relay. This can’t be undone. The file stays in your Drive.`
                : `“${deleting?.title}” will be removed from ${n} ${n === 1 ? 'target' : 'targets'}. Anything already published stays live, and the file stays in your Drive.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {live.length > 0 && (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3">
              <Checkbox checked={everywhere} onCheckedChange={(v) => setEverywhere(v === true)} className="mt-0.5" />
              <span className="flex flex-col gap-0.5">
                <span className="text-body-sm font-medium text-foreground">Also delete from {liveNames}</span>
                <span className="text-caption text-tertiary">
                  {livePlatforms.includes('tiktok') ? 'TikTok doesn’t let apps delete posts — delete it in the TikTok app.' : 'Removes the live post from each platform.'}
                </span>
              </span>
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmDelete}>
              {fromPlatforms ? 'Delete everywhere' : 'Delete post'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </CalendarActionsContext.Provider>
  )
}
