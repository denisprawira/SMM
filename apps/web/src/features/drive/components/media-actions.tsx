import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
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
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { useDeleteLocalMedia, useRenameLocalMedia } from '@/features/create-post/api'
import { cn } from '@/lib/utils'
import { useRenameDriveFile, useTrashDriveFile, useTrashDriveFiles } from '../api'
import { NameDialog } from './name-dialog'

type MediaRef = { id: string; name: string; source?: 'drive' | 'local' }

/**
 * "Move to trash" for the selected Google Drive files (one confirmation for all). Hidden without edit access or
 * selection. `onTrashed` gets the ids that went to the trash (refused ones stay selected).
 */
export function TrashSelectedButton({
  ids,
  canEditDrive,
  onTrashed,
  compact,
  className,
}: {
  ids: readonly string[]
  canEditDrive: boolean
  onTrashed: (ids: string[]) => void
  /** Icon only (mobile bar). */
  compact?: boolean
  className?: string
}) {
  const [confirming, setConfirming] = useState(false)
  const trash = useTrashDriveFiles()
  if (!canEditDrive || ids.length === 0) return null
  const n = ids.length
  const files = `${n} ${n === 1 ? 'file' : 'files'}`
  return (
    <>
      <Button
        type="button"
        variant="danger-soft"
        size={compact ? 'icon-sm' : 'sm'}
        disabled={trash.isPending}
        onClick={() => setConfirming(true)}
        aria-label={compact ? `Move ${files} to trash` : undefined}
        className={className}
      >
        {trash.isPending ? <Spinner /> : <Trash2 aria-hidden />}
        {!compact && (trash.isPending ? 'Deleting…' : `Move ${n} to trash`)}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent className="sm:max-w-[440px]">
          <AlertDialogHeader>
            <AlertDialogMedia>
              <Trash2 />
            </AlertDialogMedia>
            <AlertDialogTitle>{`Move ${files} to trash?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {n === 1 ? 'It moves' : 'They move'} to the trash in Google Drive, where you can restore {n === 1 ? 'it' : 'them'} for 30 days. Files a scheduled post uses are skipped.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => trash.mutate(ids, { onSuccess: ({ trashed }) => onTrashed(trashed) })}>
              Move to trash
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/**
 * Rename and Delete of a media file — a "⋯" menu (`overlay`: dark chip on a thumbnail, `inline`: tinted icon button)
 * or two labelled buttons (`buttons`). Device uploads always have them; Google Drive files only when the Drive is
 * connected with edit access (`canEditDrive`), where Delete moves the file to the Drive trash. Safe inside a card
 * that is a `<label>` or a clickable row: its clicks never toggle the card's selection.
 */
export function MediaActions({
  file,
  canEditDrive,
  onRemoved,
  appearance = 'inline',
  className,
}: {
  file: MediaRef
  canEditDrive: boolean
  onRemoved?: (id: string) => void
  appearance?: 'overlay' | 'inline' | 'buttons'
  className?: string
}) {
  const local = file.source === 'local'
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const renameDrive = useRenameDriveFile()
  const trashDrive = useTrashDriveFile()
  const renameLocal = useRenameLocalMedia()
  const deleteLocal = useDeleteLocalMedia()
  if (!local && !canEditDrive) return null

  const rename = (name: string) => (local ? renameLocal.mutateAsync({ id: file.id, name }) : renameDrive.mutateAsync({ id: file.id, name }))
  const remove = () => (local ? deleteLocal : trashDrive).mutate(file.id, { onSuccess: () => onRemoved?.(file.id) })

  return (
    // Portaled menus and dialogs still bubble React events to the card: stop them here.
    <span className="contents" onClick={(e) => e.stopPropagation()}>
      {appearance === 'buttons' ? (
        <span className={cn('flex flex-wrap gap-2', className)}>
          <Button type="button" variant="outline" size="sm" onClick={() => setRenaming(true)}>
            <Pencil aria-hidden />
            Rename
          </Button>
          <Button type="button" variant="danger-soft" size="sm" onClick={() => setDeleting(true)}>
            <Trash2 aria-hidden />
            {local ? 'Delete' : 'Move to trash'}
          </Button>
        </span>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={appearance === 'overlay' ? 'ghost' : 'outline'}
              size="icon-sm"
              aria-label={`Rename or delete ${file.name}`}
              title="Rename or delete"
              onClick={(e) => e.preventDefault()}
              className={cn(
                'shrink-0',
                appearance === 'overlay' && 'bg-black/60 text-white backdrop-blur-xs hover:bg-black/80 hover:text-white aria-expanded:bg-black/80 aria-expanded:text-white',
                className,
              )}
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            <DropdownMenuItem onSelect={() => setRenaming(true)}>
              <Pencil aria-hidden />
              Rename
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
              <Trash2 aria-hidden />
              {local ? 'Delete upload' : 'Move to trash'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <NameDialog
        open={renaming}
        onOpenChange={setRenaming}
        title={local ? 'Rename upload' : 'Rename file'}
        description={local ? 'The name shown in Relay.' : 'Renames the file in Google Drive too.'}
        initialName={file.name}
        submitLabel="Rename"
        onSubmit={rename}
      />

      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent className="sm:max-w-[440px]">
          <AlertDialogHeader>
            <AlertDialogMedia>
              <Trash2 />
            </AlertDialogMedia>
            <AlertDialogTitle className="break-all">{local ? `Delete “${file.name}”?` : `Move “${file.name}” to trash?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {local
                ? 'The upload is removed from Relay. This can’t be undone.'
                : 'It moves to the trash in Google Drive, where you can restore it for 30 days. Posts that already went out are not affected.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              {local ? 'Delete' : 'Move to trash'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </span>
  )
}
