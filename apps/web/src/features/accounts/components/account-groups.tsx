import { useQuery } from '@tanstack/react-query'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { PlatformLogo } from '@/components/platform-logo'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { accountGroupsQueryOptions, PLATFORMS, useDeleteAccountGroup, useSaveAccountGroup, type AccountGroup, type SocialAccount } from '../api'

type Editing = AccountGroup | 'new' | null

/** "Groups" on Social Accounts: cross-platform sets of accounts, picked in one click when creating a post. */
export function AccountGroupsCard({ accounts }: { accounts: SocialAccount[] }) {
  const { data: groups = [] } = useQuery(accountGroupsQueryOptions)
  const del = useDeleteAccountGroup()
  const [editing, setEditing] = useState<Editing>(null)
  const byId = new Map(accounts.map((a) => [a.id, a]))

  return (
    <section aria-label="Groups" className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="text-body font-medium text-foreground">Groups</h2>
          <p className="text-body-sm text-muted-foreground">Group accounts across platforms, then pick the whole group in one click when you create a post.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setEditing('new')}>
          <Plus />
          New group
        </Button>
      </div>
      {groups.length > 0 && (
        <ul className="flex flex-col rounded-lg border">
          {groups.map((g, i) => {
            const members = g.accountIds.map((id) => byId.get(id)).filter((a): a is SocialAccount => !!a)
            return (
              <li key={g.id} className={cn('flex items-center gap-3 px-3 py-2.5', i > 0 && 'border-t')}>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <p className="truncate text-body-sm font-medium text-foreground">{g.name}</p>
                  <div className="flex flex-wrap gap-x-3 gap-y-1">
                    {members.map((a) => (
                      <span key={a.id} className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground">
                        <PlatformLogo platform={a.platform} size={14} />
                        <span className="truncate">{a.handle || a.name}</span>
                      </span>
                    ))}
                    {members.length === 0 && <span className="text-caption text-tertiary">No accounts left — edit to add some</span>}
                  </div>
                </div>
                <Button variant="ghost" size="icon-sm" aria-label={`Edit ${g.name}`} onClick={() => setEditing(g)}>
                  <Pencil />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Delete ${g.name}`} disabled={del.isPending} onClick={() => del.mutate(g)}>
                  <Trash2 />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <GroupDialog key={editing === null ? 'closed' : editing === 'new' ? 'new' : editing.id} editing={editing} accounts={accounts} onClose={() => setEditing(null)} />
    </section>
  )
}

function GroupDialog({ editing, accounts, onClose }: { editing: Editing; accounts: SocialAccount[]; onClose: () => void }) {
  const group = editing && editing !== 'new' ? editing : null
  const [name, setName] = useState(group?.name ?? '')
  const [ids, setIds] = useState<string[]>(group?.accountIds ?? [])
  const save = useSaveAccountGroup()
  const valid = name.trim().length > 0 && ids.length > 0
  // Disconnected accounts can't publish; they stay listed only if the group already has them.
  const listed = PLATFORMS.flatMap((p) => accounts.filter((a) => a.platform === p && (a.status !== 'disconnected' || ids.includes(a.id))))
  const toggle = (id: string) => setIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid || save.isPending) return
    save.mutate({ id: group?.id, name: name.trim(), accountIds: ids }, { onSuccess: onClose })
  }

  return (
    <Dialog open={editing !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-120">
        <form onSubmit={submit} className="flex flex-col">
          <DialogHeader>
            <DialogTitle>{group ? 'Edit group' : 'New group'}</DialogTitle>
            <DialogDescription>Pick accounts from any platform. Choosing this group when you create a post selects all of them.</DialogDescription>
          </DialogHeader>
          {/* Dialog body: the content box has no padding; header and footer pad themselves (as in the Reschedule dialog). */}
          <div className="flex flex-col gap-4 px-6 pt-5">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="group-name">Name</Label>
              <Input id="group-name" value={name} maxLength={40} placeholder="e.g. Pixel illusion" onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <p className="text-body-sm font-medium text-foreground">
                Accounts <span className="font-normal text-tertiary">· {ids.length} selected</span>
              </p>
              <div className="flex max-h-72 flex-col overflow-y-auto rounded-lg border">
                {listed.map((a, i) => (
                  <label key={a.id} className={cn('flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-subtle', i > 0 && 'border-t')}>
                    <Checkbox checked={ids.includes(a.id)} onCheckedChange={() => toggle(a.id)} aria-label={`${a.name} (${a.handle})`} />
                    <PlatformLogo platform={a.platform} size={20} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-body-sm font-medium text-foreground">{a.name}</span>
                      <span className="truncate text-caption text-tertiary">{a.handle}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || save.isPending}>
              {group ? 'Save' : 'Create group'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
