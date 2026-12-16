import { compactCount, relativeTime } from '@smm/shared'
import { useIsMutating, useQuery } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import { AlertTriangle, Eye, Heart, Info, MessageCircle, MessageSquareReply, RefreshCw, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Topbar } from '@/components/layout/topbar'
import { PageContent, PageHeader } from '@/components/page'
import { PlatformLogo } from '@/components/platform-logo'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMediaQuery } from '@/hooks/use-media-query'
import { appNow } from '@/lib/clock'
import { cn } from '@/lib/utils'
import { accountLabel, overviewQueryOptions, useRefreshEngagement, type EngagementAccount, type EngagementOverview, type EngagementSearch } from './api'
import { CommentsPanel } from './comments-panel'
import { PostList } from './post-list'

const route = getRouteApi('/_app/engagement')

/** Re-renders every 30s so "Synced 12 min ago" stays truthful (server clock). */
function useNow(interval = 30_000) {
  const [now, setNow] = useState(() => appNow())
  useEffect(() => {
    const id = setInterval(() => setNow(appNow()), interval)
    return () => clearInterval(id)
  }, [interval])
  return now
}

export function EngagementPage() {
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const { data, isPlaceholderData } = useQuery(overviewQueryOptions(search))
  const isDesktop = useMediaQuery('(min-width: 1280px)')
  const [inboxOpen, setInboxOpen] = useState(false)
  const now = useNow()

  const set = (patch: Partial<EngagementSearch>) => navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false })
  /** Switching account resets the post: a post belongs to exactly one account. */
  const selectAccount = (account?: string) => set({ account, post: undefined, filter: undefined, q: undefined })
  const openPost = (post?: string) => {
    set({ post, q: undefined })
    if (!post) setInboxOpen(true)
  }

  /** The open post was deleted on the platform (gone after a sync): fall back to all comments. */
  const postGone = !!data && !isPlaceholderData && !!search.post && !search.pq && !data.posts.some((p) => p.key === search.post)
  useEffect(() => {
    if (postGone) navigate({ search: (prev) => ({ ...prev, post: undefined }), replace: true, resetScroll: false })
  }, [postGone, navigate])

  if (!data) return <EngagementPending />
  const account = data.accounts.find((a) => a.id === search.account)
  const post = data.posts.find((p) => p.key === search.post)
  const panel = <CommentsPanel overview={data} search={search} post={post} account={account} now={now} onSearch={set} onOpenPost={(key) => set({ post: key, q: undefined })} />
  const sheetOpen = !isDesktop && (!!search.post || inboxOpen)
  /** A TikTok account: views, likes and comment counts only, no comment text. */
  const countsOnly = account?.commentsAccess === 'unsupported'

  return (
    <>
      <Topbar breadcrumb={[{ label: 'Engagement' }]} />
      <PageContent className="xl:gap-5">
        <PageHeader
          title="Engagement"
          description="Views and comments for every post, by account. Reply without leaving Relay."
          actions={<SyncControls overview={data} search={search} now={now} countsOnly={countsOnly} />}
        />
        <AccountSwitcher accounts={data.accounts} selected={search.account} onSelect={selectAccount} />
        {account?.commentsNote && <AccountNotice account={account} />}
        <StatsRow overview={data} countsOnly={countsOnly} onNeedsReply={() => set({ filter: 'unanswered', post: undefined })} />
        <div className="grid min-h-0 items-start gap-4 xl:grid-cols-[minmax(320px,400px)_minmax(0,1fr)]">
          <PostList overview={data} search={search} now={now} onSearch={set} onOpenPost={openPost} className="xl:sticky xl:top-4" />
          {isDesktop && panel}
        </div>
      </PageContent>
      {!isDesktop && (
        <Sheet
          open={sheetOpen}
          onOpenChange={(open) => {
            if (open) return
            setInboxOpen(false)
            set({ post: undefined, q: undefined })
          }}
        >
          <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-[560px]">
            <SheetTitle className="sr-only">{post ? post.title : 'All comments'}</SheetTitle>
            <SheetDescription className="sr-only">Comments and replies</SheetDescription>
            <div className="min-h-0 flex-1 overflow-y-auto">{panel}</div>
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}

/* ── Header actions ────────────────────────────────────────────────── */

function SyncControls({ overview, search, now, countsOnly }: { overview: EngagementOverview; search: EngagementSearch; now: number; countsOnly: boolean }) {
  const refresh = useRefreshEngagement()
  const busy = useIsMutating({ mutationKey: ['engagement', 'refresh'] }) > 0
  const button = (
    <Button variant="outline" onClick={() => refresh.mutate({ account: search.account, post: search.post })} disabled={busy || !overview.canReply}>
      <RefreshCw aria-hidden className={cn('size-4', busy && 'animate-spin')} />
      {busy ? 'Refreshing…' : 'Refresh'}
    </Button>
  )
  return (
    <>
      {!countsOnly && (
        <span className="text-caption text-tertiary" aria-live="polite">
          {overview.syncedAt ? `Comments synced ${relativeTime(Date.parse(overview.syncedAt), now)}` : 'Comments not synced yet'}
        </span>
      )}
      {overview.canReply ? (
        button
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0}>{button}</span>
          </TooltipTrigger>
          <TooltipContent>Editors and above can refresh and reply.</TooltipContent>
        </Tooltip>
      )}
    </>
  )
}

/* ── Account switcher ──────────────────────────────────────────────── */

function AccountSwitcher({ accounts, selected, onSelect }: { accounts: EngagementAccount[]; selected?: string; onSelect: (id?: string) => void }) {
  const total = accounts.reduce((n, a) => n + a.unanswered, 0)
  const list = useRef<HTMLDivElement>(null)
  /** On narrow screens the pills scroll sideways: keep the selected one in view (horizontally only, no page jump). */
  useEffect(() => {
    const el = list.current
    const tab = el?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!el || !tab || el.scrollWidth <= el.clientWidth) return
    const left = tab.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft
    if (left < el.scrollLeft || left + tab.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollTo({ left: left - 16, behavior: 'smooth' })
  }, [selected])
  const pill = 'flex h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-body-sm font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
  const on = 'border-primary bg-primary-subtle text-primary-text'
  const off = 'bg-card text-foreground hover:bg-muted'
  return (
    <div ref={list} role="tablist" aria-label="Accounts" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:-mx-6 md:px-6 xl:mx-0 xl:flex-wrap xl:px-0">
      <button type="button" role="tab" aria-selected={!selected} onClick={() => onSelect(undefined)} className={cn(pill, !selected ? on : off)}>
        All accounts
        {total > 0 && <CountBadge n={total} />}
      </button>
      {accounts.map((a) => {
        const active = selected === a.id
        const warn = a.commentsAccess === 'needs_reconnect' || a.commentsAccess === 'error'
        return (
          <button key={a.id} type="button" role="tab" aria-selected={active} onClick={() => onSelect(a.id)} className={cn(pill, 'pl-2.5', active ? on : off)} title={a.commentsNote ?? `${a.name} · ${a.handle}`}>
            <PlatformLogo platform={a.platform} size={20} />
            <span className="max-w-[180px] truncate">{accountLabel(a)}</span>
            {warn ? <AlertTriangle aria-label="Needs attention" className="size-4 text-warning" /> : a.unanswered > 0 && <CountBadge n={a.unanswered} />}
          </button>
        )
      })}
    </div>
  )
}

function CountBadge({ n }: { n: number }) {
  return (
    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] leading-none font-semibold text-primary-foreground tabular-nums" aria-label={`${n} need a reply`}>
      {n > 99 ? '99+' : n}
    </span>
  )
}

function AccountNotice({ account }: { account: EngagementAccount }) {
  const unsupported = account.commentsAccess === 'unsupported'
  return (
    <Alert className={cn(!unsupported && 'border-warning bg-warning-subtle')}>
      {unsupported ? <Info aria-hidden /> : <AlertTriangle aria-hidden className="text-warning" />}
      <AlertTitle>{unsupported ? 'Counts only for TikTok' : `Comments paused for ${accountLabel(account)}`}</AlertTitle>
      <AlertDescription>
        <p>{account.commentsNote}</p>
        {!unsupported && (
          <Button asChild variant="outline" size="sm" className="mt-2">
            <Link to="/accounts">Go to Social Accounts</Link>
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}

/* ── Totals ────────────────────────────────────────────────────────── */

function StatsRow({ overview, countsOnly, onNeedsReply }: { overview: EngagementOverview; countsOnly: boolean; onNeedsReply: () => void }) {
  const t = overview.totals
  return (
    <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4 md:gap-3">
      <Stat icon={Eye} label="Views" value={compactCount(t.views)} hint={`${t.posts} ${t.posts === 1 ? 'post' : 'posts'}`} />
      <Stat icon={Heart} label="Likes" value={compactCount(t.likes)} />
      <Stat icon={MessageCircle} label="Comments" value={compactCount(t.comments)} />
      {countsOnly ? (
        <Stat icon={MessageSquareReply} label="Needs reply" value="—" hint="Reply in the TikTok app" />
      ) : (
        <Stat icon={MessageSquareReply} label="Needs reply" value={String(t.unanswered)} hint={t.unanswered ? 'Show them' : 'All caught up'} tone={t.unanswered ? 'warning' : 'default'} onClick={t.unanswered ? onNeedsReply : undefined} />
      )}
    </div>
  )
}

function Stat({ icon: Icon, label, value, hint, tone = 'default', onClick }: { icon: LucideIcon; label: string; value: string; hint?: string; tone?: 'default' | 'warning'; onClick?: () => void }) {
  const Comp = onClick ? 'button' : 'div'
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cn(
        'flex min-w-0 flex-col gap-1 rounded-xl border px-4 py-3.5 text-left shadow-xs',
        tone === 'warning' ? 'border-warning bg-warning-subtle' : 'bg-card',
        onClick && 'cursor-pointer transition-colors outline-none hover:brightness-[0.98] focus-visible:ring-[3px] focus-visible:ring-ring/50',
      )}
    >
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-body-sm font-medium text-muted-foreground">{label}</span>
        <Icon aria-hidden className={cn('size-4', tone === 'warning' ? 'text-warning' : 'text-tertiary')} />
      </span>
      <span className="text-metric text-foreground tabular-nums">{value}</span>
      {hint && <span className={cn('truncate text-caption', onClick ? 'font-medium text-warning-text' : 'text-tertiary')}>{hint}</span>}
    </Comp>
  )
}

/* ── Pending ───────────────────────────────────────────────────────── */

export function EngagementPending() {
  return (
    <>
      <Topbar breadcrumb={[{ label: 'Engagement' }]} />
      <PageContent className="xl:gap-5" aria-busy>
        <PageHeader title="Engagement" description="Views and comments for every post, by account. Reply without leaving Relay." />
        <div className="flex gap-2">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-36 rounded-full" />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-[98px] rounded-xl" />
          ))}
        </div>
        <div className="grid gap-4 xl:grid-cols-[minmax(320px,400px)_minmax(0,1fr)]">
          <Skeleton className="h-[560px] rounded-xl" />
          <Skeleton className="hidden h-[560px] rounded-xl xl:block" />
        </div>
      </PageContent>
    </>
  )
}
