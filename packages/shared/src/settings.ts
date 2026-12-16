import { z } from 'zod'
import { AssignableRoleSchema, PlatformSchema, RoleSchema, ThumbnailToneSchema, type AssignableRole, type Platform, type Role } from './primitives.ts'
import { TIME_ZONE_CATALOG, isCatalogTimeZone, type CatalogTimeZone } from './time.ts'

/*
 * Settings & team contracts (DESIGN §5.2 #50–#62, §5.3 "Settings"). Imported by subpath:
 * `import { … } from '@smm/shared/settings'`. Response objects keep the exact key order of the web types — the web's
 * dirty check is `JSON.stringify` equality between the form values and the saved value.
 */

/* ── Option lists (the pickers; UI copy verbatim) ──────────────────── */

/** Settings time zone picker (9 zones; label "America/New_York (EST, UTC−5)"). The server accepts any catalog zone. */
const SETTINGS_ZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Jakarta',
  'Asia/Singapore',
  'Australia/Sydney',
] as const satisfies readonly CatalogTimeZone[]
export type SettingsTimeZone = (typeof SETTINGS_ZONES)[number]

export const SETTINGS_TIME_ZONES: readonly { value: SettingsTimeZone; label: string; short: string }[] = SETTINGS_ZONES.map((value) => {
  const z = TIME_ZONE_CATALOG.find((t) => t.iana === value)!
  return { value, label: `${value} (${z.short}, ${z.utc})`, short: z.short }
})

/** Any zone Relay knows (`TIME_ZONE_CATALOG`, REVIEW F13). */
export const TimeZoneSchema = z.custom<CatalogTimeZone>((v) => isCatalogTimeZone(v), 'Pick a time zone from the list.')

export const WEEK_STARTS = [
  { value: 'monday', label: 'Monday' },
  { value: 'sunday', label: 'Sunday' },
  { value: 'saturday', label: 'Saturday' },
] as const
export const WeekStartSchema = z.enum(['monday', 'sunday', 'saturday'])
export type WeekStart = z.infer<typeof WeekStartSchema>

export const DATE_FORMATS = [
  { value: 'mdy-12', label: 'Nov 21, 2025 · 12-hour' },
  { value: 'mdy-24', label: 'Nov 21, 2025 · 24-hour' },
  { value: 'dmy-24', label: '21 Nov 2025 · 24-hour' },
  { value: 'iso-24', label: '2025-11-21 · 24-hour' },
] as const
export const DateFormatSchema = z.enum(['mdy-12', 'mdy-24', 'dmy-24', 'iso-24'])
export type DateFormat = z.infer<typeof DateFormatSchema>

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  editor: 'Editor',
  contributor: 'Contributor',
  viewer: 'Viewer',
}

/** Figma role legend under the Team members table (and the invite dialog's radio list). */
export const ASSIGNABLE_ROLE_OPTIONS: { value: AssignableRole; label: string; description: string }[] = [
  { value: 'admin', label: 'Admin', description: 'Manage team, billing and integrations' },
  { value: 'editor', label: 'Editor', description: 'Create, schedule and publish' },
  { value: 'contributor', label: 'Contributor', description: 'Draft posts for approval' },
  { value: 'viewer', label: 'Viewer', description: 'Read-only access' },
]

/* ── Drive image (logo / profile photo) ─────────────────────────────── */

/** An image file picked from the customer's Google Drive (previewed, never copied). Key order: id, name, tone. */
export const DriveImageSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'Invalid Drive file id'),
  name: z.string().max(512),
  tone: ThumbnailToneSchema,
})
export type DriveImage = z.infer<typeof DriveImageSchema>

/* ── Workspace (#50) ───────────────────────────────────────────────── */

export const WorkspaceSettingsSchema = z.object({
  name: z.string(),
  /** URL slug — relay.app/<slug>. */
  slug: z.string(),
  /** `null` = the workspace initial on bg/inverse. */
  logo: DriveImageSchema.nullable(),
  timeZone: TimeZoneSchema,
  weekStart: WeekStartSchema,
})
export type WorkspaceSettings = z.infer<typeof WorkspaceSettingsSchema>

/** Client rules of the Workspace card (messages verbatim). Values are checked as typed; the name is trimmed. */
export function workspaceErrors(v: Pick<WorkspaceSettings, 'name' | 'slug'>) {
  const errors: Partial<Record<keyof WorkspaceSettings, string>> = {}
  const name = v.name.trim()
  if (!name) errors.name = 'Workspace name is required.'
  else if (name.length > 48) errors.name = 'Keep the name under 48 characters.'

  if (!v.slug) errors.slug = 'Workspace URL is required.'
  else if (!/^[a-z0-9-]+$/.test(v.slug)) errors.slug = 'Use only lowercase letters, numbers and dashes.'
  else if (v.slug.length < 3) errors.slug = 'Use at least 3 characters.'
  else if (v.slug.startsWith('-') || v.slug.endsWith('-')) errors.slug = 'The URL can’t start or end with a dash.'
  return errors
}

const firstError = (errors: Record<string, string | undefined>) => Object.entries(errors).find(([, m]) => m)

/** `PUT /api/settings/workspace` body: the client rules, then the name is trimmed. */
export const WorkspaceUpdateSchema = WorkspaceSettingsSchema.extend({
  name: z.string().max(200),
  // Server-only cap (the card has none): a URL segment, not an essay.
  slug: z.string().max(63, 'Keep the URL under 64 characters.'),
})
  .superRefine((v, ctx) => {
    const hit = firstError(workspaceErrors(v))
    if (hit) ctx.addIssue({ code: 'custom', path: [hit[0]], message: hit[1]! })
  })
  .transform((v) => ({ ...v, name: v.name.trim() }))

/* ── Team (#51–#55c) ───────────────────────────────────────────────── */

export const TeamMemberSchema = z.object({
  /** User id for members (`usr_lena`), invite id for pending invites (`inv_alex`). */
  id: z.string(),
  /** `null` while the invite is pending. */
  name: z.string().nullable(),
  email: z.string(),
  /** Members: first letters of the first two words of the name. Invites: `email.slice(0, 2).toUpperCase()`. */
  initials: z.string(),
  role: RoleSchema,
  /** Social accounts this member can publish to (owner/admin: always `all`). */
  access: z.union([z.literal('all'), z.number().int().nonnegative()]),
  /** `Now` · `2h ago` · `Yesterday` · `Nov 17` · `Pending` (workspace time zone). */
  lastActive: z.string(),
  you: z.boolean().optional(),
  invite: z.object({ by: z.string(), on: z.string() }).optional(),
})
export type TeamMember = z.infer<typeof TeamMemberSchema>
export const TeamListSchema = z.array(TeamMemberSchema)

/** Same rule as the invite dialog. */
export const INVITE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export const InviteBodySchema = z.object({
  email: z
    .string()
    .transform((v) => v.trim().toLowerCase())
    .pipe(z.string().min(1, 'Enter an email address.').max(254, 'Enter a valid email, like name@company.com.').regex(INVITE_EMAIL_RE, 'Enter a valid email, like name@company.com.')),
  role: AssignableRoleSchema,
})
export type InviteBody = z.infer<typeof InviteBodySchema>

export const ChangeRoleBodySchema = z.object({ role: AssignableRoleSchema })
export type ChangeRoleBody = z.infer<typeof ChangeRoleBodySchema>

/** `POST /api/settings/team/invites/:id/resend` — the invite row plus its fresh link. */
export const ResentInviteSchema = TeamMemberSchema.extend({ inviteUrl: z.string() })
export type ResentInvite = z.infer<typeof ResentInviteSchema>

/** `POST /api/settings/team/invites/:id/link` */
export const InviteLinkSchema = z.object({ url: z.string() })
export type InviteLink = z.infer<typeof InviteLinkSchema>

/** `POST /api/invites/accept` */
export const AcceptInviteBodySchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'Invalid invite token') })
export type AcceptInviteBody = z.infer<typeof AcceptInviteBodySchema>

/* ── Profile (#56) ─────────────────────────────────────────────────── */

export const ProfileTimeZoneSchema = z.union([z.literal('workspace'), TimeZoneSchema])
export type ProfileTimeZone = z.infer<typeof ProfileTimeZoneSchema>

export const ProfileSchema = z.object({
  fullName: z.string(),
  email: z.string(),
  photo: DriveImageSchema.nullable(),
  /** `workspace` = follow the workspace default time zone. */
  timeZone: ProfileTimeZoneSchema,
  dateFormat: DateFormatSchema,
})
export type Profile = z.infer<typeof ProfileSchema>

/** Client rules of the Profile card (messages verbatim). */
export function profileErrors(v: Pick<Profile, 'fullName'>) {
  const errors: Partial<Record<keyof Profile, string>> = {}
  const name = v.fullName.trim()
  if (!name) errors.fullName = 'Full name is required.'
  else if (name.length > 60) errors.fullName = 'Keep your name under 60 characters.'
  return errors
}

/** `PUT /api/me/profile` body: `email` is ignored (it is the Google sign-in address). */
export const ProfileUpdateSchema = ProfileSchema.extend({ fullName: z.string().max(200), email: z.string().optional() })
  .superRefine((v, ctx) => {
    const hit = firstError(profileErrors(v))
    if (hit) ctx.addIssue({ code: 'custom', path: [hit[0]], message: hit[1]! })
  })
  .transform(({ email: _email, ...v }) => ({ ...v, fullName: v.fullName.trim() }))
export type ProfileUpdate = z.infer<typeof ProfileUpdateSchema>

/* ── Notifications (#57–#60) ───────────────────────────────────────── */

export const NotificationChannelSchema = z.enum(['inApp', 'email', 'slack'])
export type NotificationChannel = z.infer<typeof NotificationChannelSchema>
export const NOTIFICATION_CHANNELS: { id: NotificationChannel; label: string }[] = [
  { id: 'inApp', label: 'In-app' },
  { id: 'email', label: 'Email' },
  { id: 'slack', label: 'Slack' },
]

export const NotificationGroupSchema = z.enum(['publishing', 'accounts', 'reports'])
export type NotificationGroup = z.infer<typeof NotificationGroupSchema>
export const NOTIFICATION_GROUPS: { id: NotificationGroup; label: string }[] = [
  { id: 'publishing', label: 'Publishing' },
  { id: 'accounts', label: 'Accounts & Drive' },
  { id: 'reports', label: 'Reports' },
]

export const NotificationChannelsSchema = z.object({ inApp: z.boolean(), email: z.boolean(), slack: z.boolean() })
export type NotificationChannels = z.infer<typeof NotificationChannelsSchema>

export const NotificationEventSchema = z.object({
  id: z.string(),
  group: NotificationGroupSchema,
  title: z.string(),
  description: z.string(),
  channels: NotificationChannelsSchema,
})
export type NotificationEvent = z.infer<typeof NotificationEventSchema>

/**
 * The 7 notification events (titles/descriptions verbatim) with the defaults a member gets before changing anything.
 * `Notification.eventId` and `NotificationPreference.eventId` are these ids.
 */
export const NOTIFICATION_CATALOG: readonly { id: string; group: NotificationGroup; title: string; description: string; defaults: NotificationChannels }[] = [
  { id: 'publish_failed', group: 'publishing', title: 'A target fails to publish', description: 'Includes the error and a retry link', defaults: { inApp: true, email: true, slack: true } },
  { id: 'post_published', group: 'publishing', title: 'A post is published', description: 'One summary per post, not per target', defaults: { inApp: true, email: false, slack: false } },
  { id: 'post_upcoming', group: 'publishing', title: 'A scheduled post is about to go out', description: '15 minutes before', defaults: { inApp: false, email: false, slack: false } },
  { id: 'account_reauth', group: 'accounts', title: 'An account needs reauthorization', description: 'Sent 3 days before tokens expire', defaults: { inApp: true, email: true, slack: true } },
  { id: 'drive_issue', group: 'accounts', title: 'Google Drive is disconnected or a file goes missing', description: 'Scheduled posts using it are paused', defaults: { inApp: true, email: true, slack: false } },
  { id: 'weekly_summary', group: 'reports', title: 'Weekly performance summary', description: 'Mondays at 9:00 AM', defaults: { inApp: false, email: true, slack: false } },
  { id: 'team_activity', group: 'reports', title: 'Team activity', description: 'Invites, role changes, new connections', defaults: { inApp: true, email: false, slack: false } },
]
export const NOTIFICATION_EVENT_IDS = NOTIFICATION_CATALOG.map((e) => e.id)

export const SlackDestinationSchema = z.object({ channel: z.string(), workspace: z.string() })
export type SlackDestination = z.infer<typeof SlackDestinationSchema>

export const NotificationSettingsSchema = z.object({
  events: z.array(NotificationEventSchema),
  slack: SlackDestinationSchema,
})
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>

export const NotificationEventIdSchema = z.string().regex(/^[a-z_]{1,64}$/, 'Invalid event id')
export const ToggleNotificationBodySchema = z.object({ channel: NotificationChannelSchema, on: z.boolean() })
export type ToggleNotificationBody = z.infer<typeof ToggleNotificationBodySchema>

/** `#social-ops` (Slack channel names: lowercase, numbers, `-`, `_`, `.`; max 80). */
export const SlackChannelNameSchema = z.string().regex(/^#[a-z0-9][a-z0-9._-]{0,79}$/, 'Pick a Slack channel from the list.')
export const SetSlackChannelBodySchema = z.object({ channel: SlackChannelNameSchema })
export type SetSlackChannelBody = z.infer<typeof SetSlackChannelBodySchema>

export const SlackChannelSchema = z.object({ value: z.string(), description: z.string() })
export type SlackChannel = z.infer<typeof SlackChannelSchema>
export const SlackChannelListSchema = z.array(SlackChannelSchema)

/** Sandbox channel list (`GET /api/settings/notifications/slack/channels` without a live Slack bot). */
export const SANDBOX_SLACK_CHANNELS: readonly SlackChannel[] = [
  { value: '#social-ops', description: 'Social team · 8 members' },
  { value: '#marketing', description: 'Marketing · 23 members' },
  { value: '#content-team', description: 'Content · 6 members' },
  { value: '#alerts', description: 'Ops alerts · 12 members' },
]

/* ── Integrations & publishing defaults (#61–#62) ──────────────────── */

export const PlatformHealthSchema = z.enum(['operational', 'degraded'])
export type PlatformHealth = z.infer<typeof PlatformHealthSchema>

export const PlatformIntegrationSchema = z.object({
  platform: PlatformSchema,
  api: z.string(),
  /** "2 accounts · 1 connecting" */
  summary: z.string(),
  permissions: z.string(),
  /** Accounts on this platform whose token needs reauthorization. */
  reauth: z.number().int().nonnegative(),
  health: PlatformHealthSchema,
  healthLabel: z.string(),
})
export type PlatformIntegration = z.infer<typeof PlatformIntegrationSchema>

/** Static copy per platform API (Settings › Social platforms) and the noun its accounts are counted with. */
export const PLATFORM_INTEGRATION_COPY: Record<Platform, { api: string; permissions: string; noun: [one: string, many: string] }> = {
  tiktok: { api: 'Content Posting API', permissions: 'Upload videos, read basic profile & video stats', noun: ['account', 'accounts'] },
  instagram: { api: 'Instagram Graph API (via Facebook Login)', permissions: 'Publish Reels & posts, read insights', noun: ['account', 'accounts'] },
  facebook: { api: 'Pages API', permissions: 'Publish to Pages, read Page insights', noun: ['Page', 'Pages'] },
  youtube: { api: 'YouTube Data API v3', permissions: 'Upload videos, manage thumbnails, read analytics', noun: ['channel', 'channels'] },
}

export const PublishingDefaultsSchema = z.object({ autoRetry: z.boolean(), stagger: z.boolean(), requireApproval: z.boolean() })
export type PublishingDefaults = z.infer<typeof PublishingDefaultsSchema>
export const PublishingDefaultKeySchema = z.enum(['autoRetry', 'stagger', 'requireApproval'])
export type PublishingDefaultKey = z.infer<typeof PublishingDefaultKeySchema>

export const PUBLISHING_DEFAULTS: { key: PublishingDefaultKey; title: string; description: string }[] = [
  { key: 'autoRetry', title: 'Auto-retry failed targets', description: 'Retry twice with backoff before marking as Failed' },
  { key: 'stagger', title: 'Stagger multi-platform posts', description: 'Space targets 15 minutes apart by default' },
  { key: 'requireApproval', title: 'Require approval for Contributors', description: 'Drafts from Contributors need an Editor to schedule' },
]

export const UpdatePublishingDefaultBodySchema = z.object({ key: PublishingDefaultKeySchema, on: z.boolean() })
export type UpdatePublishingDefaultBody = z.infer<typeof UpdatePublishingDefaultBodySchema>

export const IntegrationsDataSchema = z.object({
  drive: z.object({ folder: z.string(), access: z.string() }),
  platforms: z.array(PlatformIntegrationSchema),
  defaults: PublishingDefaultsSchema,
})
export type IntegrationsData = z.infer<typeof IntegrationsDataSchema>

export type { AssignableRole, Role } from './primitives.ts'
