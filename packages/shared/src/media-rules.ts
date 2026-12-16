import type { MediaKind, Platform } from './primitives.ts'
import { aspectLabel, formatDuration } from './format.ts'

/** Caption / description limits per platform (create-post validation, server re-validation). */
export const CAPTION_LIMIT: Record<Platform, number> = { tiktok: 2200, instagram: 2200, youtube: 5000, facebook: 63206 }
export const TITLE_LIMIT = 100
/** Facebook truncates feed captions after ~3 lines. */
export const FACEBOOK_HOOK_LENGTH = 125
/** Images per carousel post. */
export const MAX_IMAGES = 10

/** Hard platform limits used by compatibility checks and sandbox publishers. */
export const PLATFORM_LIMITS = {
  /** TikTok Content Posting API video length. */
  tiktokMaxSec: 600,
  /** Instagram Reels length. */
  reelsMaxSec: 900,
  /** Instagram Stories (video) length. */
  storyMaxSec: 60,
  /** YouTube Shorts: vertical and at most 3 minutes. */
  shortMaxSec: 180,
  /** Facebook Page Reels. */
  facebookReelMaxSec: 90,
  /** Landscape videos longer than this are long-form: YouTube & Facebook only. */
  longFormSec: 300,
  tiktokCarouselMax: 35,
  instagramCarouselMax: 10,
} as const

/** The Drive metadata the rules need (no download). */
export type MediaFacts = { kind: MediaKind; durationSec?: number | null; width?: number | null; height?: number | null }

export type MediaCompat = {
  /** "9:16" ('' when dimensions are unknown). */
  aspect: string
  /** "1080×1920" */
  resolution: string
  /** "0:42" — videos only. */
  duration?: string
  /** Platforms this file cannot publish to. */
  unsupported: Platform[]
  /** Card-level warning shown in the create-post media picker. */
  warning?: string
}

const isLandscape = (m: MediaFacts) => !!m.width && !!m.height && m.width > m.height

/**
 * Platform compatibility of one Drive file. Rules:
 * - images: everywhere except YouTube;
 * - videos: TikTok ≤ 10 min, Reels ≤ 15 min; landscape videos over 5 min are long-form → YouTube & Facebook only.
 * Warnings: "Too long for TikTok & Reels" (> 10 min, both blocked), "YouTube & Facebook only" (long-form ≤ 10 min),
 * "Too long for TikTok" (TikTok only).
 */
export function mediaCompat(m: MediaFacts): MediaCompat {
  const aspect = aspectLabel(m.width ?? 0, m.height ?? 0)
  const resolution = m.width && m.height ? `${m.width}×${m.height}` : ''
  if (m.kind === 'image') return { aspect, resolution, unsupported: ['youtube'] }
  const sec = m.durationSec ?? 0
  const longForm = isLandscape(m) && sec > PLATFORM_LIMITS.longFormSec
  const tiktok = sec > PLATFORM_LIMITS.tiktokMaxSec || longForm
  const instagram = sec > PLATFORM_LIMITS.reelsMaxSec || longForm
  const unsupported: Platform[] = [...(tiktok ? (['tiktok'] as const) : []), ...(instagram ? (['instagram'] as const) : [])]
  let warning: string | undefined
  if (tiktok && instagram) warning = sec > PLATFORM_LIMITS.tiktokMaxSec ? 'Too long for TikTok & Reels' : 'YouTube & Facebook only'
  else if (tiktok) warning = 'Too long for TikTok'
  else if (instagram) warning = 'Too long for Reels'
  return { aspect, resolution, duration: formatDuration(sec), unsupported, ...(warning ? { warning } : {}) }
}

/** YouTube Shorts: vertical (9:16) video up to 3 minutes. Accepts Drive facts or a create-post file with `aspect`. */
export function canBeShort(media?: (MediaFacts & { aspect?: string }) | null) {
  if (!media || media.kind !== 'video') return false
  const aspect = media.aspect ?? aspectLabel(media.width ?? 0, media.height ?? 0)
  return (media.durationSec ?? 0) <= PLATFORM_LIMITS.shortMaxSec && aspect === '9:16'
}

/** Instagram Story: a video up to 60 s. */
export const canBeStory = (media?: MediaFacts | null) => media?.kind === 'video' && (media.durationSec ?? 0) <= PLATFORM_LIMITS.storyMaxSec

/** Facebook Page Reel: a vertical video up to 90 s (unknown dimensions → regular Page video). */
export const canBeFacebookReel = (media?: MediaFacts | null) =>
  media?.kind === 'video' && !!media.width && !!media.height && media.height > media.width && (media.durationSec ?? Infinity) <= PLATFORM_LIMITS.facebookReelMaxSec

/**
 * Image limits of the live publishing APIs (Instagram Graph: JPEG ≤ 8 MB; TikTok photo posts: JPEG/WebP ≤ 20 MB;
 * Facebook Page photos ≤ 10 MB). Deliberately NOT part of `mediaCompat` (the create-post picker figures stay as
 * DESIGN §9.8 lists them); live publishers call `imagePublishIssue` in `preflight()` and fail with
 * ERR_UNSUPPORTED_MEDIA before streaming.
 */
export const PLATFORM_IMAGE_RULES: Record<Platform, { formats: readonly string[]; maxMb: number } | null> = {
  instagram: { formats: ['JPG', 'JPEG'], maxMb: 8 },
  tiktok: { formats: ['JPG', 'JPEG', 'WEBP'], maxMb: 20 },
  facebook: { formats: ['JPG', 'JPEG', 'PNG', 'GIF', 'BMP', 'TIFF'], maxMb: 10 },
  youtube: null,
}

/** Why a live platform API would reject this image, or null. */
export function imagePublishIssue(file: { kind: MediaKind; format: string; sizeMb: number }, platform: Platform): string | null {
  if (file.kind !== 'image') return null
  const rule = PLATFORM_IMAGE_RULES[platform]
  if (!rule) return 'Images can’t be published to this platform'
  if (!rule.formats.includes(file.format.toUpperCase())) return `${file.format.toUpperCase()} images aren’t accepted (use ${rule.formats.filter((f) => f !== 'JPEG').join(' or ')})`
  if (file.sizeMb > rule.maxMb) return `Image is over the ${rule.maxMb} MB limit`
  return null
}
