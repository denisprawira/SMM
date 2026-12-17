import { Link, type LinkProps } from '@tanstack/react-router'
import { Bell, Funnel } from 'lucide-react'
import type { ReactNode } from 'react'
import { RelayLogo } from '@/components/brand'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { useSession } from '@/features/session/api'

export type Crumb = { label: string; to?: LinkProps['to'] }

type TopbarProps = {
  /** Trail after the workspace name, e.g. [{ label: 'Settings', to: '/settings' }, { label: 'Integrations' }]. */
  breadcrumb: Crumb[]
  /** Mobile header title; defaults to the last crumb. */
  mobileTitle?: string
  /** Replaces the mobile bell, e.g. a filter button (Figma M02–M04). */
  mobileActions?: ReactNode
  /** Show the avatar at the end of the mobile header (default true; Library M02 hides it). */
  mobileAvatar?: boolean
}

/**
 * Mobile (<768) app header: logo, title, bell, avatar. Tablet and desktop have
 * no top bar (Figma v2) — the sidebar holds New post / notifications and each
 * page header holds its own actions. `breadcrumb` still names the page.
 */
export function Topbar({ breadcrumb, mobileTitle, mobileActions, mobileAvatar = true }: TopbarProps) {
  const session = useSession()
  const title = mobileTitle ?? breadcrumb[breadcrumb.length - 1]?.label ?? ''

  return (
    <>
      <header className="sticky top-0 z-20 flex h-[52px] shrink-0 items-center gap-2 border-b bg-background pr-3 pl-4 md:hidden">
        <Link to="/" aria-label="Relay home">
          <RelayLogo size={26} />
        </Link>
        <h1 className="truncate text-h3 text-foreground">{title}</h1>
        <div className="flex-1" />
        {mobileActions ?? (
          <Button variant="ghost" size="icon-lg" aria-label="Notifications" className="text-muted-foreground">
            <Bell className="size-5" />
          </Button>
        )}
        {mobileAvatar && (
          <Link to="/settings/profile" aria-label="Profile">
            <Avatar size="sm">
              <AvatarFallback>{session.user.initials}</AvatarFallback>
            </Avatar>
          </Link>
        )}
      </header>
    </>
  )
}

/** Mobile header filter button with an "active filters" dot (Figma M03/M04). */
export function MobileFilterButton({ activeFilters = 0, label = 'Filters', onClick }: { activeFilters?: number; label?: string; onClick?: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-label={activeFilters ? `${label} (${activeFilters} active)` : label}
      disabled={!onClick}
      onClick={onClick}
      className="relative text-muted-foreground"
    >
      <Funnel className="size-5" />
      {activeFilters > 0 && <span aria-hidden className="absolute top-1.5 right-1.5 size-2 rounded-full bg-primary ring-2 ring-background" />}
    </Button>
  )
}
