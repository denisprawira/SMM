import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Bell, ChevronsUpDown, Plus, Search, Settings } from 'lucide-react'
import { GoogleDriveLogo, RelayLogo } from '@/components/brand'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { driveQueryOptions } from '@/features/drive/api'
import { failedJobsCountQueryOptions } from '@/features/monitoring/api'
import { useSession } from '@/features/session/api'
import { cn } from '@/lib/utils'
import { NAV_ITEMS } from './nav'

/**
 * Figma "App Sidebar v2" (53:296, 232px) — desktop ≥1280px. One chrome layer:
 * workspace switcher, New post + search, nav, Drive status, user row
 * (notifications + account settings). Pages carry their own header actions.
 */
export function AppSidebar({ className }: { className?: string }) {
  const session = useSession()
  // Live state from the features that own it; the session snapshot covers the first paint.
  const failedJobs = useQuery(failedJobsCountQueryOptions).data ?? session.failedJobs
  const liveDrive = useQuery(driveQueryOptions).data
  const drive = liveDrive
    ? { connected: liveDrive.connected, email: liveDrive.email, usedTb: liveDrive.storage.usedTb, totalTb: liveDrive.storage.totalTb }
    : session.drive

  return (
    <aside className={cn('sticky top-0 h-dvh w-[232px] shrink-0 flex-col overflow-y-auto bg-canvas px-2.5 pt-3 pb-3', className)}>
      <button
        type="button"
        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
        title={`${session.workspace.plan} · ${session.workspace.members} members`}
      >
        <RelayLogo size={24} />
        <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">{session.workspace.name}</span>
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-tertiary" />
      </button>

      <div className="mt-2.5 flex items-center gap-1.5">
        <Button asChild size="sm" className="h-8 flex-1">
          <Link to="/create">
            <Plus />
            New post
          </Link>
        </Button>
        <Button variant="outline" size="icon" aria-label="Search" title="Search (⌘K)" className="shadow-none">
          <Search />
        </Button>
      </div>

      <nav aria-label="Primary" className="mt-3.5 flex flex-col gap-px">
        {NAV_ITEMS.map((item) => (
          <Link
            key={item.label}
            to={item.to}
            activeOptions={{ exact: item.exact ?? false, includeSearch: false }}
            className="group flex h-8 items-center gap-2.5 rounded-md px-2 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground"
          >
            <item.icon aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-body font-medium">{item.label}</span>
            {item.showFailedCount && failedJobs > 0 && <Badge variant="destructive">{failedJobs}</Badge>}
          </Link>
        ))}
      </nav>

      <div className="min-h-4 flex-1" />

      <Link
        to="/settings/integrations/drive"
        className="flex items-center gap-2 rounded-lg px-2 py-2 transition-colors hover:bg-muted/60"
        title={drive.connected ? `${drive.email} · files stay in your Drive` : 'Connect Drive to browse your media'}
      >
        <GoogleDriveLogo size={16} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-body-sm font-medium text-foreground">Google Drive</span>
          <span className="truncate text-caption text-tertiary">
            {drive.connected ? `${drive.usedTb} of ${drive.totalTb} TB used` : 'Not connected'}
          </span>
        </span>
        <span
          aria-label={drive.connected ? 'Connected' : 'Not connected'}
          className={cn('size-[7px] shrink-0 rounded-full', drive.connected ? 'bg-success' : 'bg-[var(--border-strong)]')}
        />
      </Link>

      <div className="mt-1 flex items-center gap-2 border-t pt-2 pl-2">
        <Avatar size="sm">
          <AvatarFallback>{session.user.initials}</AvatarFallback>
        </Avatar>
        <span className="min-w-0 flex-1 truncate text-body-sm font-medium text-foreground" title={session.user.email}>
          {session.user.name}
        </span>
        <Button variant="ghost" size="icon-sm" aria-label="Notifications" title="Notifications">
          <Bell />
        </Button>
        <Button asChild variant="ghost" size="icon-sm" aria-label="Account settings" title="Account settings">
          <Link to="/settings/profile">
            <Settings />
          </Link>
        </Button>
      </div>
    </aside>
  )
}
