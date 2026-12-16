import { z } from 'zod'
import { ConnectionStatusSchema, IdSchema, PlatformSchema } from './primitives.ts'

/**
 * Social accounts contracts (DESIGN §5.2 #24–#32). Imported by subpath: `import { … } from '@smm/shared/accounts'`.
 * The shapes are the web's existing `SocialAccount` plus additive fields (marked +).
 */

export const ACCOUNT_TYPES = ['Business', 'Creator', 'Page', 'Channel', 'Brand channel'] as const
export const AccountTypeSchema = z.enum(ACCOUNT_TYPES)
export type AccountType = z.infer<typeof AccountTypeSchema>

/** Why a pending connection or a reconnect ended without connecting (404 `details.reason`, `reconnectError`). */
export const OAUTH_END_REASONS = ['cancelled', 'denied', 'already_connected', 'mismatch', 'expired', 'failed'] as const
export const OAuthEndReasonSchema = z.enum(OAUTH_END_REASONS)
export type OAuthEndReason = z.infer<typeof OAuthEndReasonSchema>

/** `GET /api/accounts` row (server-formatted strings, computed with the server clock). */
export const SocialAccountSchema = z.object({
  id: z.string(),
  platform: PlatformSchema,
  name: z.string(),
  /** "@northwind.studio" or "facebook.com/northwindstudio" ('' while a live connection is pending). */
  handle: z.string(),
  initials: z.string(),
  status: ConnectionStatusSchema,
  accountType: AccountTypeSchema,
  /** "Synced 4 min ago", "Token expires in 2 days", "Disconnected by Maya · Nov 2", "Waiting for TikTok approval…". */
  lastSync: z.string(),
  /** Token problems render the "Last sync" value in warning text (`status === 'reauth'`). */
  lastSyncWarning: z.boolean().optional(),
  /** "182K followers", "58.9K subscribers", "—" while connecting. */
  audience: z.string(),
  /** A reconnect (re-auth) is in flight — the card shows Connecting without a Cancel. */
  reconnecting: z.boolean().optional(),
  /** A manual refresh is in flight. */
  syncing: z.boolean().optional(),
  /** + IANA zone of the account's audience (create-post best times). */
  audienceTz: z.string(),
  /** + Public profile URL, when known. */
  profileUrl: z.string().nullable(),
  /** + The account has publish targets on non-deleted posts (Calendar / Monitoring account filters). */
  hasTargets: z.boolean(),
  /** + Why the last reconnect of this account failed (cleared when a reconnect starts or succeeds). */
  reconnectError: OAuthEndReasonSchema.optional(),
})
export type SocialAccount = z.infer<typeof SocialAccountSchema>
export const SocialAccountListSchema = z.array(SocialAccountSchema)

/** Client-chosen id of a new connection (`newConnectionId()` → `acc_<base36 time>`). */
export const NewAccountIdSchema = z.string().regex(/^acc_[a-z0-9]{4,20}$/, 'Invalid account id')

/** `POST /api/accounts/connections` */
export const ConnectAccountBodySchema = z.object({ platform: PlatformSchema, id: NewAccountIdSchema }).strict()
export type ConnectAccountBody = z.infer<typeof ConnectAccountBodySchema>
/**
 * 201. `authorizeUrl` is the provider consent screen to open in a popup (live), or `null` in sandbox, where the
 * connection completes by itself after `oauthDelayMs`. `account.id` is the requested id unless it was already taken.
 */
export const ConnectAccountResultSchema = z.object({ account: SocialAccountSchema, authorizeUrl: z.string().nullable() })
export type ConnectAccountResult = z.infer<typeof ConnectAccountResultSchema>

/** `POST /api/accounts/reconnect`, `POST /api/accounts/refresh` */
export const AccountIdsBodySchema = z.object({ accountIds: z.array(IdSchema).min(1).max(50) }).strict()
export type AccountIdsBody = z.infer<typeof AccountIdsBodySchema>

/** One consent screen. Meta re-authorizes several Instagram / Facebook accounts in one consent; TikTok and YouTube one each. */
export const AuthorizeUrlSchema = z.object({
  accountId: z.string(),
  /** + Every account this consent re-authorizes (the first one is `accountId`). */
  accountIds: z.array(z.string()),
  url: z.string(),
})
export type AuthorizeUrl = z.infer<typeof AuthorizeUrlSchema>

/** `POST /api/accounts/reconnect` → accounts now `connecting` with `reconnecting: true` (sandbox: `authorizeUrls` empty). */
export const ReconnectResultSchema = z.object({ accounts: z.array(SocialAccountSchema), authorizeUrls: z.array(AuthorizeUrlSchema) })
export type ReconnectResult = z.infer<typeof ReconnectResultSchema>

/* ── Account groups ──────────────────────────────────────────────── */

/** A named set of accounts across platforms: one click selects them in Create post; also the Analytics / Overview account filter. */
export const AccountGroupSchema = z.object({ id: z.string(), name: z.string(), accountIds: z.array(z.string()) })
export type AccountGroup = z.infer<typeof AccountGroupSchema>
export const AccountGroupsSchema = z.array(AccountGroupSchema)

/** `POST /api/account-groups`, `PUT /api/account-groups/:id`. */
export const AccountGroupBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Name the group.').max(40, 'Use 40 characters or fewer.'),
    accountIds: z.array(z.string().min(1).max(64)).min(1, 'Pick at least one account.').max(100),
  })
  .strict()
export type AccountGroupBody = z.infer<typeof AccountGroupBodySchema>

/** `window.opener.postMessage` payload of the OAuth popup callback page (`/api/oauth/:platform/callback`). */
export const OAuthPopupMessageSchema = z.object({
  type: z.literal('relay:oauth'),
  ok: z.boolean(),
  reason: z.string().nullable(),
})
export type OAuthPopupMessage = z.infer<typeof OAuthPopupMessageSchema>
export const OAUTH_POPUP_MESSAGE_TYPE = 'relay:oauth'

/** Poll interval while a consent popup is open (DESIGN §6.5). */
export const OAUTH_POLL_MS = 750
