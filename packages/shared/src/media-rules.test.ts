import { describe, expect, it } from 'vitest'
import { canBeShort, mediaCompat } from './media-rules.ts'

// Drive index (features/drive/data.ts) → the create-post media picker (DESIGN §9.8 #8).
const v = (durationSec: number, width: number, height: number) => ({ kind: 'video' as const, durationSec, width, height })

describe('mediaCompat', () => {
  it('reproduces the picker warnings', () => {
    expect(mediaCompat(v(768, 1920, 1080))).toMatchObject({ aspect: '16:9', unsupported: ['tiktok', 'instagram'], warning: 'Too long for TikTok & Reels' }) // founders
    expect(mediaCompat(v(516, 1920, 1080))).toMatchObject({ unsupported: ['tiktok', 'instagram'], warning: 'YouTube & Facebook only' }) // seams
    expect(mediaCompat(v(662, 1080, 1920))).toMatchObject({ aspect: '9:16', unsupported: ['tiktok'], warning: 'Too long for TikTok' }) // spring
  })
  it('short and medium videos fit everywhere', () => {
    for (const m of [v(42, 1080, 1920), v(60, 1920, 1080), v(134, 1920, 1080), v(51, 1080, 1350)]) {
      const c = mediaCompat(m)
      expect(c.unsupported).toEqual([])
      expect(c.warning).toBeUndefined()
    }
    expect(mediaCompat(v(60, 1920, 1080))).toEqual({ aspect: '16:9', resolution: '1920×1080', duration: '1:00', unsupported: [] })
  })
  it('images: everywhere but YouTube, no warning', () => {
    expect(mediaCompat({ kind: 'image', width: 3024, height: 4032 })).toEqual({ aspect: '3:4', resolution: '3024×4032', unsupported: ['youtube'] })
  })
})

describe('canBeShort', () => {
  it('vertical 9:16 up to 3 minutes', () => {
    expect(canBeShort(v(42, 1080, 1920))).toBe(true)
    expect(canBeShort(v(180, 1080, 1920))).toBe(true)
    expect(canBeShort(v(181, 1080, 1920))).toBe(false)
    expect(canBeShort(v(60, 1920, 1080))).toBe(false)
    expect(canBeShort({ kind: 'video', durationSec: 42, aspect: '9:16' })).toBe(true)
    expect(canBeShort({ kind: 'image', width: 1080, height: 1920 })).toBe(false)
    expect(canBeShort(undefined)).toBe(false)
  })
})

describe('imagePublishIssue (live API limits, not shown in the picker)', () => {
  it('flags PNG for Instagram/TikTok and > 8 MB for Instagram', async () => {
    const { imagePublishIssue } = await import('./media-rules.ts')
    expect(imagePublishIssue({ kind: 'image', format: 'PNG', sizeMb: 4.2 }, 'instagram')).toMatch(/PNG images aren’t accepted/)
    expect(imagePublishIssue({ kind: 'image', format: 'PNG', sizeMb: 4.2 }, 'tiktok')).toMatch(/PNG/)
    expect(imagePublishIssue({ kind: 'image', format: 'PNG', sizeMb: 4.2 }, 'facebook')).toBeNull()
    expect(imagePublishIssue({ kind: 'image', format: 'JPG', sizeMb: 8.4 }, 'instagram')).toBe('Image is over the 8 MB limit')
    expect(imagePublishIssue({ kind: 'image', format: 'JPG', sizeMb: 6.1 }, 'instagram')).toBeNull()
    expect(imagePublishIssue({ kind: 'video', format: 'MP4', sizeMb: 999 }, 'instagram')).toBeNull()
  })
})
