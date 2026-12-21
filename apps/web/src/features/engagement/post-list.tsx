import { compactCount, relativeTime } from '@smm/shared'
import { Eye, Heart, Inbox, MessageCircle } from 'lucide-react'
import { EmptyState } from '@/components/empty-state'
import { PlatformLogo } from '@/components/platform-logo'
import { SearchInput } from '@/components/search-input'
import { Thumbnail } from '@/components/thumbnail'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { accountLabel, type EngagementOverview, type EngagementPost, type EngagementSearch, type EngagementSort } from './api'
import { useDebouncedParam } from './use-debounced-param'

const SORT_LABEL: Record<EngagementSort, string> = { recent: 'Newest', views: 'Most viewed', comments: 'Most comments', unanswered: 'Needs reply' }

const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

/**
 * Left column: "All comments" (inbox across the posts in view) then every post with its views, comments, likes and
 * how many comments still need a reply. Selecting one opens its comments.
 */
export function PostList({
  overview,
  search,
  now,
  onSearch,
  onOpenPost,
  className,
}: {
  overview: EngagementOverview
  search: EngagementSearch
  now: number
  onSearch: (patch: Partial<EngagementSearch>) => void
  onOpenPost: (key?: string) => void
  className?: string
}) {
  const [text, setText] = useDebouncedParam(search.pq, (pq) => onSearch({ pq }))
  const labelOf = new Map(overview.accounts.map((a) => [a.id, accountLabel(a)]))
  const inboxActive = !search.post
  const unanswered = overview.totals.unanswered

  return (
    <section aria-label="Posts" className={cn('flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs', className)}>
      <div className="flex flex-col gap-2.5 border-b p-3">
        <div className="flex items-center justify-between gap-2 px-1">
          <h2 className="text-h3 text-foreground">Posts</h2>
          <span className="text-caption text-tertiary tabular-nums">{overview.totals.posts}</span>
        </div>
        <div className="flex gap-2">
          <SearchInput size="sm" placeholder="Search posts" value={text} onChange={(e) => setText(e.target.value)} containerClassName="min-w-0 flex-1" aria-label="Search posts" />
          <Select value={search.sort ?? 'recent'} onValueChange={(v) => onSearch({ sort: v === 'recent' ? undefined : (v as EngagementSort) })}>
            <SelectTrigger size="sm" className="w-[138px] shrink-0" aria-label="Sort posts">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {(Object.keys(SORT_LABEL) as EngagementSort[]).map((s) => (
                <SelectItem key={s} value={s}>
                  {SORT_LABEL[s]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <ul className="flex max-h-[calc(100dvh-220px)] min-h-0 flex-col gap-0.5 overflow-y-auto p-1.5 xl:max-h-[calc(100dvh-140px)]">
        <li>
          <button
            type="button"
            onClick={() => onOpenPost(undefined)}
            aria-current={inboxActive ? 'true' : undefined}
            className={cn('flex w-full items-center gap-3 rounded-lg p-2.5 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', inboxActive ? 'bg-primary-subtle' : 'hover:bg-muted')}
          >
            <span className={cn('flex size-12 shrink-0 items-center justify-center rounded-lg', inboxActive ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>
              <Inbox aria-hidden className="size-5" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-body-sm font-medium text-foreground">All comments</span>
              <span className="text-caption text-muted-foreground">Newest first, across {search.account ? 'this account' : 'every account'}</span>
            </span>
            {unanswered > 0 && <UnansweredBadge n={unanswered} />}
          </button>
        </li>

        {overview.posts.length === 0 ? (
          <li className="p-2">
            <EmptyState
              variant="plain"
              icon={MessageCircle}
              title={search.pq ? 'No posts match' : 'No posts yet'}
              description={search.pq ? 'Try another search.' : 'Posts show up after the next sync with each platform. Use Refresh to sync now.'}
            />
          </li>
        ) : (
          overview.posts.map((p) => <PostRow key={p.key} post={p} handle={labelOf.get(p.accountId) ?? ''} active={search.post === p.key} now={now} onOpen={() => onOpenPost(p.key)} />)
        )}
      </ul>
    </section>
  )
}

function PostRow({ post, handle, active, now, onOpen }: { post: EngagementPost; handle: string; active: boolean; now: number; onOpen: () => void }) {
  const last = post.lastCommentAt ? relativeTime(Date.parse(post.lastCommentAt), now) : null
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'true' : undefined}
        className={cn('flex w-full items-start gap-3 rounded-lg p-2.5 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', active ? 'bg-primary-subtle' : 'hover:bg-muted')}
      >
        <span className="relative shrink-0">
          <Thumbnail tone={post.tone} src={post.thumbnailUrl ?? undefined} ratio={1} className="size-12 rounded-lg" />
          <PlatformLogo platform={post.platform} size={18} stacked className="absolute -right-1 -bottom-1" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="line-clamp-2 text-body-sm font-medium text-foreground">{post.title}</span>
          <span className="truncate text-caption text-muted-foreground">
            {handle} · {day(post.publishedOn)}
            {last && ` · last comment ${last}`}
          </span>
          <span className="flex items-center gap-3 text-caption text-muted-foreground tabular-nums">
            <Metric icon={Eye} label="views" value={post.views} />
            <Metric icon={MessageCircle} label="comments" value={post.comments} />
            <Metric icon={Heart} label="likes" value={post.likes} />
            {!post.commentsSupported && <span className="text-tertiary">Counts only</span>}
          </span>
        </span>
        {post.unanswered > 0 && <UnansweredBadge n={post.unanswered} />}
      </button>
    </li>
  )
}

function Metric({ icon: Icon, label, value }: { icon: typeof Eye; label: string; value: number }) {
  return (
    <span className="inline-flex items-center gap-1" aria-label={`${value} ${label}`}>
      <Icon aria-hidden className="size-3.5 text-tertiary" />
      {compactCount(value)}
    </span>
  )
}

function UnansweredBadge({ n }: { n: number }) {
  return (
    <span className="mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] leading-none font-semibold text-primary-foreground tabular-nums" title={`${n} ${n === 1 ? 'comment needs' : 'comments need'} a reply`}>
      {n > 99 ? '99+' : n}
    </span>
  )
}
