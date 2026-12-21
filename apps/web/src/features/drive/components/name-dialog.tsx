import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'

const MAX_NAME = 255

type NameDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  label?: string
  initialName?: string
  submitLabel: string
  onSubmit: (name: string) => Promise<unknown>
}

/**
 * One-field dialog for a file or folder name ("Rename", "New folder"). The extension of `initialName` stays out of the
 * initial selection, so typing replaces just the name. `onSubmit` resolves to close the dialog, rejects to keep it open.
 */
export function NameDialog({ open, onOpenChange, ...form }: NameDialogProps) {
  const [pending, setPending] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      {/* Content unmounts when closed, so every opening starts from `initialName`. */}
      <DialogContent className="sm:max-w-[420px]" onOpenAutoFocus={(e) => e.preventDefault()}>
        <NameForm {...form} pending={pending} setPending={setPending} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function NameForm({
  title,
  description,
  label = 'Name',
  initialName = '',
  submitLabel,
  onSubmit,
  pending,
  setPending,
  onClose,
}: Omit<NameDialogProps, 'open' | 'onOpenChange'> & { pending: boolean; setPending: (pending: boolean) => void; onClose: () => void }) {
  const id = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(initialName)

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    const dot = initialName.lastIndexOf('.')
    input.setSelectionRange(0, dot > 0 ? dot : initialName.length)
  }, [initialName])

  const trimmed = name.trim()
  const error = trimmed.length > MAX_NAME ? `At most ${MAX_NAME} characters` : null

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!trimmed || error || pending) return
    if (initialName && trimmed === initialName.trim()) return onClose()
    setPending(true)
    try {
      await onSubmit(trimmed)
      onClose()
    } catch {
      // The mutation's toast explains it; keep the dialog open to retry.
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>{label}</Label>
        <Input ref={inputRef} id={id} value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!error} autoComplete="off" disabled={pending} />
        {error && <p className="text-caption text-destructive">{error}</p>}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" disabled={!trimmed || !!error || pending}>
          {pending && <Spinner />}
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  )
}
