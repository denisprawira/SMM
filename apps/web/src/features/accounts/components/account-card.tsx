import { Copy, Ellipsis, ExternalLink, Link as LinkIcon, LoaderCircle, LogOut, RefreshCw, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { StatusPill } from '@/components/status-pill'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { PLATFORM_LABEL } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useCancelConnection, useReconnectAccounts, useRefreshAccounts, type SocialAccount } from '../api'
import { AVATAR_TONE } from '../platform-copy'
import { ConfirmAccountDialog, type ConfirmKind } from './confirm-account-dialog'

const PROFILE_URL: Record<SocialAccount['platform'], (handle: string) => string> = {
  tiktok: (h) => `https://www.tiktok.com/${h}`,
  instagram: (h) => `https://www.instagram.com/${h.replace(/^@/, '')}`,
  facebook: (h) => `https://${h}`,
  youtube: (h) => `https://www.youtube.com/${h}`,
}

/** Figma v2 05 account row: identity · status · last sync · audience · fix action, with the full action menu. */
export function AccountCard({ account }: { account: SocialAccount }) {
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null)
  const reconnect = useReconnectAccounts()
  const refresh = useRefreshAccounts()
  const cancel = useCancelConnection()

  const platform = PLATFORM_LABEL[account.platform]
  // Built from the handle like the Figma build; live accounts without a handle use the platform's profile URL.
  const profileUrl = account.handle ? PROFILE_URL[account.platform](account.handle) : account.profileUrl
  const disconnected = account.status === 'disconnected'
  const pendingNew = account.status === 'connecting' && !account.reconnecting

  const copyHandle = () => {
    void navigator.clipboard?.writeText(account.handle)
    toast.success('Copied to clipboard', { description: account.handle })
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-2.5 md:flex-nowrap">
      <Avatar className={cn('shrink-0', disconnected && 'opacity-50')}>
        <AvatarFallback className={AVATAR_TONE[account.platform]}>{account.initials}</AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-1 flex-col md:w-60 md:flex-none">
        <p className={cn('truncate text-body-sm font-medium', disconnected ? 'text-muted-foreground' : 'text-foreground')}>{account.name}</p>
        <p className="truncate text-caption text-tertiary">
          {account.handle} · {account.accountType}
        </p>
      </div>
      <div className="order-last flex w-full items-center gap-3 pl-11 md:order-none md:contents">
        <div className="md:w-44 md:shrink-0">
          <StatusPill status={account.status} label={account.status === 'reauth' ? 'Reauth required' : undefined} />
        </div>
        <p className={cn('truncate text-caption md:w-40 md:shrink-0', account.lastSyncWarning ? 'text-warning-text' : 'text-muted-foreground')} title="Last sync">
          {account.lastSync}
        </p>
        <p className="hidden truncate text-caption text-muted-foreground lg:block lg:w-32 lg:shrink-0" title="Audience">
          {account.audience}
        </p>
      </div>
      <div className="hidden flex-1 md:block" />
      <div className="flex shrink-0 items-center gap-1">
        {pendingNew ? (
          <>
            <p className="hidden truncate text-caption text-tertiary xl:block">Finish sign-in in the {platform} window</p>
            <Button variant="ghost" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate(account)}>
              Cancel
            </Button>
          </>
        ) : account.reconnecting ? (
          <Button variant="ghost" size="sm" disabled>
            <LoaderCircle className="animate-spin" />
            Reconnecting…
          </Button>
        ) : account.status === 'reauth' || disconnected ? (
          <Button variant={account.status === 'reauth' ? 'default' : 'outline'} size="sm" onClick={() => reconnect.mutate([account])}>
            {disconnected ? <LinkIcon /> : <RefreshCw />}
            Reconnect
          </Button>
        ) : null}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`More actions for ${account.name}`} className="text-tertiary">
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            {pendingNew ? (
              <DropdownMenuItem disabled={cancel.isPending} onSelect={() => cancel.mutate(account)}>
                <X />
                Cancel connection
              </DropdownMenuItem>
            ) : (
              <>
                {account.status === 'connected' && (
                  <DropdownMenuItem disabled={account.syncing} onSelect={() => refresh.mutate([account])}>
                    <RefreshCw />
                    Refresh data
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem disabled={account.reconnecting} onSelect={() => reconnect.mutate([account])}>
                  {disconnected ? <LinkIcon /> : <RefreshCw />}
                  Reconnect
                </DropdownMenuItem>
                {!disconnected && profileUrl && (
                  <DropdownMenuItem asChild>
                    <a href={profileUrl} target="_blank" rel="noreferrer">
                      <ExternalLink />
                      Open on {platform}
                    </a>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={copyHandle}>
                  <Copy />
                  Copy {account.handle.startsWith('@') ? 'handle' : 'link'}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {disconnected ? (
                  <DropdownMenuItem variant="destructive" onSelect={() => setConfirm('remove')}>
                    <Trash2 />
                    Remove from workspace
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem variant="destructive" disabled={account.reconnecting} onSelect={() => setConfirm('disconnect')}>
                    <LogOut />
                    Disconnect
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ConfirmAccountDialog account={account} kind={confirm} onOpenChange={(open) => !open && setConfirm(null)} />
    </div>
  )
}
