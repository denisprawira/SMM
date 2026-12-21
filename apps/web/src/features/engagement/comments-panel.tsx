import { compactCount, PLATFORM_LABEL, relativeTime } from '@smm/shared'
import { useInfiniteQuery } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, ExternalLink, Eye, Heart, Inbox, MessageCircle, MessageCircleOff, Reply, Send, SearchX } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { EmptyState } from '@/components/empty-state'
import { PlatformLogo } from '@/components/platform-logo'
import { SearchInput } from '@/components/search-input'
import { SegmentedControl } from '@/components/segmented-control'
import { Thumbnail } from '@/components/thumbnail'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  accountLabel,
  COMMENT_REPLY_MAX,
  commentsQueryOptions,
  useReply,
  type CommentReply,
  type EngagementAccount,
  type EngagementComment,
  type EngagementOverview,
  type EngagementPost,
  type EngagementSearch,
} from './api'
import { useDebouncedParam } from './use-debounced-param'

const QUICK_REPLIES = ['Thank you! 💛', 'Thanks for watching! 🙌', 'We just sent you a DM 📩'] as const

const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/**
 * Right column: the selected post (or every post: "All comments") with its comment threads, newest first. Filter to
 * the comments that still need a reply, search by text or person, and reply inline as the account.
 */
export function CommentsPanel({
  overview,
  search,
  post,
  account,
  now,
  onSearch,
  onOpenPost,
}: {
  overview: EngagementOverview
  search: EngagementSearch
  post?: EngagementPost
  account?: EngagementAccount
  now: number
  onSearch: (patch: Partial<EngagementSearch>) => void
  onOpenPost: (key: string) => void
}) {
  const [text, setText] = useDebouncedParam(search.q, (q) => onSearch({ q }))
  /** TikTok: counts only. A TikTok post, or the TikTok account's inbox, has no comment text to list. */
  const supported = post ? post.commentsSupported : account?.commentsAccess !== 'unsupported'
  const query = useInfiniteQuery({ ...commentsQueryOptions(search), enabled: supported })
  const comments = query.data?.pages.flatMap((p) => p.comments) ?? []
  const accountOf = new Map(overview.accounts.map((a) => [a.id, a]))
  const unanswered = post ? post.unanswered : overview.totals.unanswered
  const filter = search.filter ?? 'all'

  return (
    <section aria-label="Comments" className="flex min-h-[560px] min-w-0 flex-col rounded-xl border bg-card shadow-xs max-xl:min-h-full max-xl:rounded-none max-xl:border-0 max-xl:shadow-none">
      {post ? <PostHeader post={post} account={accountOf.get(post.accountId)} /> : <InboxHeader account={account} />}

      {supported && (
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <SegmentedControl
            aria-label="Show"
            value={filter}
            onValueChange={(v) => onSearch({ filter: v === 'all' ? undefined : 'unanswered' })}
            options={[
              { value: 'all', label: 'All' },
              { value: 'unanswered', label: unanswered ? `Needs reply (${unanswered})` : 'Needs reply' },
            ]}
          />
          <SearchInput size="sm" placeholder="Search comments or people" value={text} onChange={(e) => setText(e.target.value)} containerClassName="w-full sm:ml-auto sm:w-[260px]" aria-label="Search comments" />
        </div>
      )}

      {!supported ? (
        <TikTokNotice post={post} />
      ) : query.isPending ? (
        <CommentsSkeleton />
      ) : query.isError ? (
        <EmptyState
          variant="plain"
          className="my-auto py-12"
          icon={AlertTriangle}
          title="Couldn’t load comments"
          description="Check your connection and try again."
          action={
            <Button variant="outline" size="sm" onClick={() => query.refetch()}>
              Try again
            </Button>
          }
        />
      ) : comments.length === 0 ? (
        <NoComments filter={filter} searching={!!search.q} post={post} />
      ) : (
        <>
          <ul className="flex flex-col divide-y">
            {comments.map((c) => {
              const owner = accountOf.get(c.accountId)
              return (
                <CommentItem
                  key={c.id}
                  comment={c}
                  account={owner}
                  canReply={overview.canReply && owner?.status === 'connected'}
                  showPost={!post}
                  now={now}
                  onOpenPost={() => onOpenPost(c.postKey)}
                />
              )
            })}
          </ul>
          {query.hasNextPage && (
            <div className="border-t p-3">
              <Button variant="ghost" className="w-full" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
                {query.isFetchingNextPage ? <Spinner /> : null}
                {query.isFetchingNextPage ? 'Loading…' : 'Load older comments'}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}

/* ── Headers ───────────────────────────────────────────────────────── */

function PostHeader({ post, account }: { post: EngagementPost; account?: EngagementAccount }) {
  return (
    <header className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-start">
      <div className="flex min-w-0 flex-1 gap-3">
        <Thumbnail tone={post.tone} src={post.thumbnailUrl ?? undefined} ratio={1} className="size-14 shrink-0 rounded-lg" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
            <PlatformLogo platform={post.platform} size={16} />
            <span className="truncate">
              {account ? `${accountLabel(account)} · ` : ''}{day(post.publishedOn)}
            </span>
          </p>
          <h2 className="line-clamp-2 text-h3 text-foreground">{post.title}</h2>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-muted-foreground tabular-nums">
            <Figure icon={Eye} value={compactCount(post.views)} label="views" />
            <Figure icon={Heart} value={compactCount(post.likes)} label="likes" />
            <Figure icon={MessageCircle} value={compactCount(post.comments)} label="comments" />
            <span>{post.engRate.toFixed(1)}% engagement</span>
          </div>
        </div>
      </div>
      {post.externalUrl && (
        <Button asChild variant="outline" size="sm" className="shrink-0 self-start">
          <a href={post.externalUrl} target="_blank" rel="noreferrer">
            <ExternalLink aria-hidden className="size-4" />
            Open on {PLATFORM_LABEL[post.platform]}
          </a>
        </Button>
      )}
    </header>
  )
}

function Figure({ icon: Icon, value, label }: { icon: typeof Eye; value: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <Icon aria-hidden className="size-3.5 text-tertiary" />
      <span className="font-medium text-foreground">{value}</span> {label}
    </span>
  )
}

function InboxHeader({ account }: { account?: EngagementAccount }) {
  return (
    <header className="flex items-center gap-3 border-b p-4">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-subtle text-primary-text">
        <Inbox aria-hidden className="size-5" />
      </span>
      <div className="min-w-0">
        <h2 className="text-h3 text-foreground">All comments</h2>
        <p className="truncate text-caption text-muted-foreground">{account ? `${accountLabel(account)} · ${PLATFORM_LABEL[account.platform]}` : 'Every account'} · newest first</p>
      </div>
    </header>
  )
}

/* ── States ────────────────────────────────────────────────────────── */

function TikTokNotice({ post }: { post?: EngagementPost }) {
  const count = post ? `This video has ${post.comments.toLocaleString('en-US')} ${post.comments === 1 ? 'comment' : 'comments'}. ` : ''
  return (
    <EmptyState
      variant="plain"
      className="my-auto py-12"
      icon={MessageCircleOff}
      title="TikTok keeps comments in its app"
      description={`${count}TikTok doesn’t share comment text with other apps, so read and reply on TikTok. Views, likes and comment counts here stay up to date.`}
      action={
        post?.externalUrl ? (
          <Button asChild variant="outline" size="sm">
            <a href={post.externalUrl} target="_blank" rel="noreferrer">
              <ExternalLink aria-hidden className="size-4" />
              Open on TikTok
            </a>
          </Button>
        ) : undefined
      }
    />
  )
}

function NoComments({ filter, searching, post }: { filter: string; searching: boolean; post?: EngagementPost }) {
  if (searching) return <EmptyState variant="plain" className="my-auto py-12" icon={SearchX} title="No comments match" description="Try another word or name." />
  if (filter === 'unanswered') return <EmptyState variant="plain" className="my-auto py-12" icon={CheckCircle2} title="All caught up" description="Every comment here has a reply." />
  return (
    <EmptyState
      variant="plain"
      className="my-auto py-12"
      icon={MessageCircle}
      title="No comments yet"
      description={post && post.comments > 0 ? 'Comments on this post load within 30 minutes. Use Refresh to load them now.' : 'New comments show up here within 30 minutes of being posted.'}
    />
  )
}

function CommentsSkeleton() {
  return (
    <ul className="flex flex-col divide-y" aria-busy aria-label="Loading comments">
      {Array.from({ length: 4 }, (_, i) => (
        <li key={i} className="flex gap-3 p-4">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-4 w-full max-w-[420px]" />
            <Skeleton className="h-4 w-24" />
          </div>
        </li>
      ))}
    </ul>
  )
}

/* ── Comment thread ────────────────────────────────────────────────── */

const AVATAR_TONES = ['bg-info-subtle text-info-text', 'bg-success-subtle text-success-text', 'bg-warning-subtle text-warning-text', 'bg-danger-subtle text-danger-text', 'bg-primary-subtle text-primary-text', 'bg-muted text-muted-foreground']

function initials(name: string) {
  const parts = name.replace(/^@/, '').split(/[\s._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase()
}

function PersonAvatar({ author, size = 'default' }: { author: CommentReply['author']; size?: 'default' | 'sm' }) {
  let h = 0
  for (const ch of author.name) h = (h * 31 + ch.charCodeAt(0)) | 0
  return (
    <Avatar className={cn('shrink-0', size === 'sm' ? 'size-7' : 'size-9')}>
      {author.avatarUrl && <AvatarImage src={author.avatarUrl} alt="" referrerPolicy="no-referrer" />}
      <AvatarFallback className={cn('text-caption font-semibold', author.isOwner ? 'bg-primary text-primary-foreground' : AVATAR_TONES[Math.abs(h) % AVATAR_TONES.length])}>{initials(author.name)}</AvatarFallback>
    </Avatar>
  )
}

function CommentItem({ comment, account, canReply, showPost, now, onOpenPost }: { comment: EngagementComment; account?: EngagementAccount; canReply: boolean; showPost: boolean; now: number; onOpenPost: () => void }) {
  const [replying, setReplying] = useState(false)
  const { author } = comment
  const hidden = comment.replyCount - comment.replies.length
  return (
    <li className={cn('flex gap-3 px-4 py-4', !comment.answered && !author.isOwner && 'bg-warning-subtle/40')}>
      <PersonAvatar author={author} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <span className="text-body-sm font-semibold text-foreground">{author.name}</span>
          {author.handle && author.handle.replace(/^@/, '') !== author.name && <span className="text-caption text-muted-foreground">{author.handle}</span>}
          <time dateTime={comment.publishedAt} title={new Date(comment.publishedAt).toLocaleString()} className="text-caption text-tertiary">
            · {relativeTime(Date.parse(comment.publishedAt), now)}
          </time>
          <span className="ml-auto">
            {author.isOwner ? <Badge variant="accent">Your comment</Badge> : comment.answered ? <Badge variant="success">Replied</Badge> : <Badge variant="warning">Needs reply</Badge>}
          </span>
        </div>

        {showPost && (
          <button type="button" onClick={onOpenPost} className="mt-1 inline-flex max-w-full items-center gap-1.5 rounded-md bg-muted px-2 py-0.5 text-caption text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <PlatformLogo platform={comment.platform} size={14} />
            <span className="truncate">
              {account ? `${accountLabel(account)} · ` : ''}on “{comment.postTitle}”
            </span>
          </button>
        )}

        <p className="mt-1.5 text-body break-words whitespace-pre-wrap text-foreground">{comment.text}</p>

        <div className="mt-1.5 flex items-center gap-1">
          <span className="mr-2 inline-flex items-center gap-1 text-caption text-muted-foreground tabular-nums" aria-label={`${comment.likeCount} likes`}>
            <Heart aria-hidden className="size-3.5" />
            {comment.likeCount}
          </span>
          {canReply && !replying && (
            <Button variant="ghost" size="xs" onClick={() => setReplying(true)}>
              <Reply aria-hidden className="size-3.5" />
              Reply
            </Button>
          )}
        </div>

        {(comment.replies.length > 0 || hidden > 0) && (
          <ul className="mt-3 flex flex-col gap-3 border-l-2 pl-3.5">
            {comment.replies.map((r) => (
              <ReplyItem key={r.id} reply={r} now={now} />
            ))}
            {hidden > 0 && (
              <li className="text-caption text-tertiary">
                {hidden} more {hidden === 1 ? 'reply' : 'replies'} on {PLATFORM_LABEL[comment.platform]}
              </li>
            )}
          </ul>
        )}

        {replying && <ReplyComposer commentId={comment.id} replyAs={account ? accountLabel(account) : 'this account'} onDone={() => setReplying(false)} />}
      </div>
    </li>
  )
}

function ReplyItem({ reply, now }: { reply: CommentReply; now: number }) {
  return (
    <li className="flex gap-2.5">
      <PersonAvatar author={reply.author} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-1.5">
          <span className="text-body-sm font-semibold text-foreground">{reply.author.name}</span>
          {reply.author.isOwner && <Badge variant="accent">You</Badge>}
          <time dateTime={reply.publishedAt} title={new Date(reply.publishedAt).toLocaleString()} className="text-caption text-tertiary">
            · {relativeTime(Date.parse(reply.publishedAt), now)}
          </time>
        </div>
        <p className="mt-0.5 text-body-sm break-words whitespace-pre-wrap text-foreground">{reply.text}</p>
        {reply.sentBy && <p className="mt-0.5 text-caption text-tertiary">Sent by {reply.sentBy} from Relay</p>}
      </div>
    </li>
  )
}

function ReplyComposer({ commentId, replyAs, onDone }: { commentId: string; replyAs: string; onDone: () => void }) {
  const [text, setText] = useState('')
  const reply = useReply()
  const over = text.length > COMMENT_REPLY_MAX
  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    const value = text.trim()
    if (!value || over || reply.isPending) return
    reply.mutate(
      { commentId, text: value },
      {
        onSuccess: () => {
          setText('')
          onDone()
        },
      },
    )
  }
  return (
    <form onSubmit={submit} className="mt-3 flex flex-col gap-2 rounded-lg border bg-background p-2.5 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
      <Textarea
        autoFocus
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
          if (e.key === 'Escape') onDone()
        }}
        placeholder={`Reply publicly as ${replyAs}…`}
        aria-label={`Reply as ${replyAs}`}
        className="min-h-[60px] resize-none border-0 p-1 shadow-none focus-visible:ring-0"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        {QUICK_REPLIES.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => setText((t) => (t.trim() ? `${t.trimEnd()} ${q}` : q))}
            className="rounded-full border px-2.5 py-1 text-caption text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {q}
          </button>
        ))}
        <span className={cn('ml-auto text-caption tabular-nums', over ? 'font-medium text-danger-text' : 'text-tertiary')}>
          {text.length}/{COMMENT_REPLY_MAX}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!text.trim() || over || reply.isPending} title="Send (⌘/Ctrl + Enter)">
          {reply.isPending ? <Spinner /> : <Send aria-hidden className="size-4" />}
          {reply.isPending ? 'Sending…' : 'Send'}
        </Button>
      </div>
    </form>
  )
}
