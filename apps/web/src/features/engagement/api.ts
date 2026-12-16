import {
  ENGAGEMENT_SORTS,
  type CommentFilter,
  type CommentReply,
  type CommentsPage,
  type EngagementComment,
  type EngagementOverview,
  type EngagementRefreshResult,
  type EngagementSort,
} from '@smm/shared/engagement'
import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiRequest, isApiError } from '@/lib/api'

export type { CommentFilter, CommentReply, EngagementAccount, EngagementComment, EngagementOverview, EngagementPost, EngagementSort } from '@smm/shared/engagement'
export { COMMENT_REPLY_MAX } from '@smm/shared/engagement'

/** `@handle` where the platform has one; the page name for Facebook (whose handle is a URL). */
export const accountLabel = (a: { handle: string; name: string }) => (a.handle.startsWith('@') ? a.handle : a.name)

/* ── URL state ─────────────────────────────────────────────────────── */

/** Everything optional; defaults (all accounts, all posts, newest first, every comment) stay out of the URL. */
export type EngagementSearch = {
  /** Social account id. */
  account?: string
  /** `postKey` of the open post; omitted = every post's comments (inbox). */
  post?: string
  sort?: EngagementSort
  /** Post title search. */
  pq?: string
  filter?: Extract<CommentFilter, 'unanswered'>
  /** Comment text / author search. */
  q?: string
}

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined)

export function parseEngagementSearch(search: Record<string, unknown>): EngagementSearch {
  const account = str(search.account, 64)
  const post = str(search.post, 130)
  const sort = str(search.sort, 20) as EngagementSort | undefined
  return {
    account: account && /^[A-Za-z0-9_-]+$/.test(account) ? account : undefined,
    post: post && /^[A-Za-z0-9_-]+~[A-Za-z0-9_-]+$/.test(post) ? post : undefined,
    sort: sort && ENGAGEMENT_SORTS.includes(sort) && sort !== 'recent' ? sort : undefined,
    pq: str(search.pq, 120),
    filter: search.filter === 'unanswered' ? 'unanswered' : undefined,
    q: str(search.q, 120),
  }
}

/* ── Queries ───────────────────────────────────────────────────────── */

export const overviewQueryOptions = (s: Pick<EngagementSearch, 'account' | 'sort' | 'pq'>) =>
  queryOptions({
    queryKey: ['engagement', 'posts', { account: s.account ?? 'all', sort: s.sort ?? 'recent', q: s.pq ?? '' }],
    queryFn: () => apiRequest<EngagementOverview>('/api/engagement/posts', { query: { account: s.account, sort: s.sort, q: s.pq } }),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  })

type CommentsKey = Pick<EngagementSearch, 'account' | 'post' | 'filter' | 'q'>

export const commentsQueryOptions = (s: CommentsKey) =>
  infiniteQueryOptions({
    queryKey: ['engagement', 'comments', { account: s.account ?? 'all', post: s.post ?? null, filter: s.filter ?? 'all', q: s.q ?? '' }],
    queryFn: ({ pageParam }) => apiRequest<CommentsPage>('/api/engagement/comments', { query: { account: s.account, post: s.post, filter: s.filter, q: s.q, cursor: pageParam, limit: 20 } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 30_000,
  })

/* ── Mutations ─────────────────────────────────────────────────────── */

const errorMessage = (e: unknown) => (isApiError(e) ? e.message : 'Something went wrong. Try again.')

/** Sends a reply as the account, then shows it in every loaded thread and refreshes the "Needs reply" counts. */
export function useReply() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: ['engagement', 'reply'],
    mutationFn: ({ commentId, text }: { commentId: string; text: string }) => apiRequest<CommentReply>(`/api/engagement/comments/${commentId}/reply`, { method: 'POST', json: { text } }),
    onSuccess: (reply, { commentId }) => {
      qc.setQueriesData<InfiniteData<CommentsPage>>({ queryKey: ['engagement', 'comments'] }, (data) =>
        data
          ? {
              ...data,
              pages: data.pages.map((p) => ({
                ...p,
                comments: p.comments.map((c): EngagementComment => (c.id === commentId || c.replies.some((r) => r.id === commentId) ? { ...c, answered: true, replyCount: c.replyCount + 1, replies: [...c.replies, reply] } : c)),
              })),
            }
          : data,
      )
      void qc.invalidateQueries({ queryKey: ['engagement', 'posts'] })
      toast.success('Reply posted')
    },
    onError: (e) => toast.error(errorMessage(e)),
  })
}

/** Pulls new views, counts and comments for the account / post in view. */
export function useRefreshEngagement() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: ['engagement', 'refresh'],
    mutationFn: (scope: { account?: string; post?: string }) => apiRequest<EngagementRefreshResult>('/api/engagement/refresh', { method: 'POST', json: scope }),
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ['engagement'] })
      void qc.invalidateQueries({ queryKey: ['analytics'] })
      if (res.failed.length) toast.warning(res.failed.length === 1 ? res.failed[0]!.message : `${res.failed.length} accounts couldn’t be refreshed. Check the account list for details.`)
      else toast.success('Up to date')
    },
    onError: (e) => toast.error(errorMessage(e)),
  })
}
