import { z } from 'zod'
import { canBeShort, type MediaFacts } from './media-rules.ts'
import type { Platform } from './primitives.ts'

/**
 * Per-target publishing settings (create-post "Customize" step). Stored on `publish_targets.settings` and read by
 * publishers, so they live in a foundation file; `create-post.ts` re-exports them.
 */
export const TikTokPrivacySchema = z.enum(['everyone', 'friends', 'only-me'])
export type TikTokPrivacy = z.infer<typeof TikTokPrivacySchema>
export const YouTubeVisibilitySchema = z.enum(['public', 'unlisted', 'private'])
export type YouTubeVisibility = z.infer<typeof YouTubeVisibilitySchema>

export const TikTokSettingsSchema = z.object({
  platform: z.literal('tiktok'),
  /** `null` = use the shared caption. */
  caption: z.string().nullable(),
  coverFrame: z.number().int(),
  whoCanView: TikTokPrivacySchema,
  allowComments: z.boolean(),
  allowDuet: z.boolean(),
  allowStitch: z.boolean(),
  brandedContent: z.boolean(),
})
export const InstagramSettingsSchema = z.object({
  platform: z.literal('instagram'),
  caption: z.string().nullable(),
  coverFrame: z.number().int(),
  /** Single video: a Reel or a 24-hour Story (videos up to 60 s). */
  publishAs: z.enum(['reel', 'story']).default('reel'),
  shareToFeed: z.boolean(),
  allowComments: z.boolean(),
  hideLikes: z.boolean(),
})
export const YouTubeSettingsSchema = z.object({
  platform: z.literal('youtube'),
  publishAs: z.enum(['short', 'video']),
  title: z.string(),
  /** `null` = use the shared caption. */
  description: z.string().nullable(),
  /** Drive image used as the custom thumbnail (regular videos only). */
  thumbnailId: z.string().nullable(),
  visibility: YouTubeVisibilitySchema,
  category: z.string(),
  playlist: z.string(),
  tags: z.array(z.string()),
  madeForKids: z.boolean(),
})
export const FacebookSettingsSchema = z.object({
  platform: z.literal('facebook'),
  /** Vertical videos up to 90 s: a Page Reel or a regular Page video (other videos are always Page videos). */
  publishAs: z.enum(['reel', 'video']).default('reel'),
  caption: z.string().nullable(),
  allowComments: z.boolean(),
  allowEmbedding: z.boolean(),
})
export const TargetSettingsSchema = z.discriminatedUnion('platform', [TikTokSettingsSchema, InstagramSettingsSchema, YouTubeSettingsSchema, FacebookSettingsSchema])

export type TikTokSettings = z.infer<typeof TikTokSettingsSchema>
export type InstagramSettings = z.infer<typeof InstagramSettingsSchema>
export type YouTubeSettings = z.infer<typeof YouTubeSettingsSchema>
export type FacebookSettings = z.infer<typeof FacebookSettingsSchema>
export type TargetSettings = z.infer<typeof TargetSettingsSchema>
export type SettingsFor<P extends Platform> = Extract<TargetSettings, { platform: P }>

/** Default stagger offsets per platform in minutes (Figma: IG/TikTok on time, YouTube +15m, Facebook +1h). */
export const STAGGER_OFFSET: Record<Platform, number> = { instagram: 0, tiktok: 0, youtube: 15, facebook: 60 }

/** YouTube category label → API category id. */
export const YOUTUBE_CATEGORY_ID: Record<string, string> = {
  'Howto & Style': '26',
  'People & Blogs': '22',
  Entertainment: '24',
  Education: '27',
  'Film & Animation': '1',
}

export function defaultSettings(platform: Platform, media?: (MediaFacts & { aspect?: string }) | null): TargetSettings {
  switch (platform) {
    case 'tiktok':
      return { platform, caption: null, coverFrame: 0, whoCanView: 'everyone', allowComments: true, allowDuet: true, allowStitch: false, brandedContent: false }
    case 'instagram':
      return { platform, caption: null, coverFrame: 0, publishAs: 'reel', shareToFeed: true, allowComments: true, hideLikes: false }
    case 'youtube':
      return {
        platform,
        publishAs: canBeShort(media) ? 'short' : 'video',
        title: '',
        description: null,
        thumbnailId: null,
        visibility: 'public',
        category: 'Howto & Style',
        playlist: 'none',
        tags: [],
        madeForKids: false,
      }
    case 'facebook':
      return { platform, publishAs: 'reel', caption: null, allowComments: true, allowEmbedding: true }
  }
}
