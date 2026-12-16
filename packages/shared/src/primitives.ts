import { z } from 'zod'

/* ── Enums (mirror the Prisma enums 1:1) ───────────────────────────── */

/** Figma group order (Accounts, Monitoring, Integrations). */
export const PLATFORMS = ['tiktok', 'instagram', 'facebook', 'youtube'] as const
export const PlatformSchema = z.enum(PLATFORMS)
export type Platform = z.infer<typeof PlatformSchema>
export const isPlatform = (value: unknown): value is Platform => PLATFORMS.includes(value as Platform)

export const PLATFORM_LABEL: Record<Platform, string> = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  facebook: 'Facebook',
  youtube: 'YouTube',
}

/** Analytics / Overview / create-post order. */
export const ANALYTICS_PLATFORM_ORDER: readonly Platform[] = ['tiktok', 'instagram', 'youtube', 'facebook']

/** Publishing status is per target (platform + account), never per content item. */
export const PUBLISH_STATUSES = ['draft', 'scheduled', 'processing', 'published', 'failed', 'cancelled'] as const
export const PublishStatusSchema = z.enum(PUBLISH_STATUSES)
export type PublishStatus = z.infer<typeof PublishStatusSchema>

export const CONNECTION_STATUSES = ['connected', 'reauth', 'disconnected', 'connecting'] as const
export const ConnectionStatusSchema = z.enum(CONNECTION_STATUSES)
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>

export const MEDIA_KINDS = ['video', 'image'] as const
export const MediaKindSchema = z.enum(MEDIA_KINDS)
export type MediaKind = z.infer<typeof MediaKindSchema>

/** Placeholder palette for Drive previews (Figma "Thumbnail" tones). */
export const THUMBNAIL_TONES = ['sunset', 'ocean', 'forest', 'studio', 'night', 'sand', 'berry', 'slate'] as const
export const ThumbnailToneSchema = z.enum(THUMBNAIL_TONES)
export type ThumbnailTone = z.infer<typeof ThumbnailToneSchema>

/** Settings roles, highest first. */
export const ROLES = ['owner', 'admin', 'editor', 'contributor', 'viewer'] as const
export const RoleSchema = z.enum(ROLES)
export type Role = z.infer<typeof RoleSchema>
/** Roles that can be given through the API (never `owner`). */
export const ASSIGNABLE_ROLES = ['admin', 'editor', 'contributor', 'viewer'] as const
export const AssignableRoleSchema = z.enum(ASSIGNABLE_ROLES)
export type AssignableRole = z.infer<typeof AssignableRoleSchema>
/** Higher = more permissions. */
export const ROLE_RANK: Record<Role, number> = { owner: 5, admin: 4, editor: 3, contributor: 2, viewer: 1 }
export const roleAtLeast = (role: Role, min: Role) => ROLE_RANK[role] >= ROLE_RANK[min]

export type Trend = 'up' | 'down' | 'neutral'

export const PROVIDER_MODES = ['sandbox', 'live'] as const
export const ProviderModeSchema = z.enum(PROVIDER_MODES)
export type ProviderMode = z.infer<typeof ProviderModeSchema>

/* ── Common request pieces ─────────────────────────────────────────── */

/** Every id in a path (`job_8f21c4`, `acc_tt_studio`, `post_spring`, `c1`). */
export const IdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid id')
export const IdsBodySchema = z.object({ ids: z.array(IdSchema).min(1).max(500) })
export type IdsBody = z.infer<typeof IdsBodySchema>
export const PlatformParamSchema = PlatformSchema
/** `YYYY-MM-DD` */
export const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')

/* ── Naming helpers ────────────────────────────────────────────────── */

/** "@northwind.studio" for TikTok/Instagram, the Page / channel name for Facebook/YouTube. */
export const accountDisplayLabel = (a: { platform: Platform; name: string; handle: string }) =>
  a.platform === 'tiktok' || a.platform === 'instagram' ? a.handle : a.name

/** How an account is named in sentences: the @handle when it has one, otherwise the Page / channel name. */
export const accountLabel = (a: { name: string; handle: string }) => (a.handle.startsWith('@') ? a.handle : a.name)

/** "Maya Rahman" → "MR" (first letters of the first two words). */
export function initialsOf(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.charAt(0))
    .join('')
    .toUpperCase()
}

/** "Maya Rahman" → "Maya". */
export const firstNameOf = (name: string) => name.trim().split(/\s+/)[0] ?? ''
