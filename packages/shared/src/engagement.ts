// Engagement (comments monitor) contracts. Imported by subpath: `import { … } from '@smm/shared/engagement'`.
import { z } from 'zod'
import { ConnectionStatusSchema, IsoDateSchema, PlatformSchema, ThumbnailToneSchema, type Platform } from './primitives.ts'

/**
 * Platforms whose API gives Relay the comment text. TikTok's Display API (Login Kit) reports only `comment_count`;
 * comment text needs TikTok's separate Business API, which Relay does not use.
 */
export const COMMENT_TEXT_PLATFORMS: readonly Platform[] = ['instagram', 'facebook', 'youtube']
export const commentsSupported = (platform: Platform) => COMMENT_TEXT_PLATFORMS.includes(platform)

/** Longest reply Relay sends (Instagram allows 2,200 characters, the lowest of the three platforms). */
export const COMMENT_REPLY_MAX = 2200

/** `${contentId}~${accountId}`: one platform post (a Relay post published to two accounts is two posts here). */
export const postKey = (contentId: string, accountId: string) => `${contentId}~${accountId}`
export function parsePostKey(key: string): { contentId: string; accountId: string } | null {
  const [contentId, accountId, ...rest] = key.split('~')
  return contentId && accountId && !rest.length ? { contentId, accountId } : null
}
const PostKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}~[A-Za-z0-9_-]{1,64}$/, 'Not a post key')

/** Whether Relay can read comments of an account: unsupported (TikTok), missing permission (reconnect), or failing. */
export const COMMENTS_ACCESS = ['ok', 'unsupported', 'needs_reconnect', 'error'] as const
export const CommentsAccessSchema = z.enum(COMMENTS_ACCESS)
export type CommentsAccess = z.infer<typeof CommentsAccessSchema>

/* ── GET /api/engagement/posts ─────────────────────────────────────── */

export const ENGAGEMENT_SORTS = ['recent', 'views', 'comments', 'unanswered'] as const
export const EngagementSortSchema = z.enum(ENGAGEMENT_SORTS)
export type EngagementSort = z.infer<typeof EngagementSortSchema>

export const EngagementPostsQuerySchema = z.object({
  /** Social account id, or `all`. */
  account: z.string().max(64).optional(),
  q: z.string().trim().max(120).optional(),
  sort: EngagementSortSchema.optional(),
})
export type EngagementPostsQuery = z.infer<typeof EngagementPostsQuerySchema>

export const EngagementAccountSchema = z.object({
  id: z.string(),
  platform: PlatformSchema,
  name: z.string(),
  handle: z.string(),
  initials: z.string(),
  status: ConnectionStatusSchema,
  commentsAccess: CommentsAccessSchema,
  /** Why comments can't be read (shown under the account), when `commentsAccess` is not `ok`. */
  commentsNote: z.string().nullable(),
  /** Platform posts of the account in the monitor. */
  posts: z.number(),
  unanswered: z.number(),
})
export type EngagementAccount = z.infer<typeof EngagementAccountSchema>

export const EngagementPostSchema = z.object({
  key: z.string(),
  contentId: z.string(),
  accountId: z.string(),
  platform: PlatformSchema,
  title: z.string(),
  tone: ThumbnailToneSchema,
  publishedOn: IsoDateSchema,
  /** Link to the post on the platform, when known. */
  externalUrl: z.string().nullable(),
  /** The platform's preview image of the post (https), when it has one. */
  thumbnailUrl: z.string().nullable(),
  views: z.number(),
  likes: z.number(),
  /** Comment count reported by the platform (the insights sync), including comments Relay has no text for. */
  comments: z.number(),
  shares: z.number().nullable(),
  engRate: z.number(),
  commentsSupported: z.boolean(),
  /** Top-level comments Relay has the text of. */
  storedComments: z.number(),
  /** Top-level comments from other people without a reply from the account. */
  unanswered: z.number(),
  lastCommentAt: z.string().nullable(),
})
export type EngagementPost = z.infer<typeof EngagementPostSchema>

export const EngagementOverviewSchema = z.object({
  accounts: z.array(EngagementAccountSchema),
  posts: z.array(EngagementPostSchema),
  totals: z.object({ posts: z.number(), views: z.number(), likes: z.number(), comments: z.number(), unanswered: z.number() }),
  /** Last successful comments sync of the accounts in scope. */
  syncedAt: z.string().nullable(),
  /** Whether the caller may reply and refresh (editor and above). */
  canReply: z.boolean(),
})
export type EngagementOverview = z.infer<typeof EngagementOverviewSchema>

/* ── GET /api/engagement/comments ──────────────────────────────────── */

export const COMMENT_FILTERS = ['all', 'unanswered'] as const
export const CommentFilterSchema = z.enum(COMMENT_FILTERS)
export type CommentFilter = z.infer<typeof CommentFilterSchema>

export const CommentsQuerySchema = z.object({
  /** One post (`postKey`); omitted = every post of the account filter (unified inbox). */
  post: PostKeySchema.optional(),
  account: z.string().max(64).optional(),
  q: z.string().trim().max(120).optional(),
  filter: CommentFilterSchema.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
})
export type CommentsQuery = z.infer<typeof CommentsQuerySchema>

export const CommentAuthorSchema = z.object({
  name: z.string(),
  handle: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /** Written by the connected account itself (your page/channel/profile). */
  isOwner: z.boolean(),
})
export type CommentAuthor = z.infer<typeof CommentAuthorSchema>

export const CommentReplySchema = z.object({
  id: z.string(),
  author: CommentAuthorSchema,
  text: z.string(),
  likeCount: z.number(),
  publishedAt: z.string(),
  /** Sent from Relay, by this team member. */
  sentBy: z.string().nullable(),
})
export type CommentReply = z.infer<typeof CommentReplySchema>

export const EngagementCommentSchema = CommentReplySchema.extend({
  postKey: z.string(),
  postTitle: z.string(),
  platform: PlatformSchema,
  accountId: z.string(),
  replyCount: z.number(),
  /** The account has replied to it. */
  answered: z.boolean(),
  replies: z.array(CommentReplySchema),
})
export type EngagementComment = z.infer<typeof EngagementCommentSchema>

export const CommentsPageSchema = z.object({
  comments: z.array(EngagementCommentSchema),
  nextCursor: z.string().nullable(),
})
export type CommentsPage = z.infer<typeof CommentsPageSchema>

/* ── POST /api/engagement/comments/:id/reply ───────────────────────── */

export const ReplyBodySchema = z.object({ text: z.string().trim().min(1, 'Write a reply first').max(COMMENT_REPLY_MAX, `Replies are limited to ${COMMENT_REPLY_MAX} characters`) })
export type ReplyBody = z.infer<typeof ReplyBodySchema>

/* ── POST /api/engagement/refresh ──────────────────────────────────── */

export const EngagementRefreshBodySchema = z.object({ post: PostKeySchema.optional(), account: z.string().max(64).optional() })
export type EngagementRefreshBody = z.infer<typeof EngagementRefreshBodySchema>

export const EngagementRefreshResultSchema = z.object({
  syncedAt: z.string(),
  /** Accounts whose comments could not be read this time. */
  failed: z.array(z.object({ accountId: z.string(), message: z.string() })),
})
export type EngagementRefreshResult = z.infer<typeof EngagementRefreshResultSchema>
