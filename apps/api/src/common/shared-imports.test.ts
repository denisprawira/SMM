import { describe, expect, it } from 'vitest'
import { PLATFORMS, TIME_ZONE_CATALOG } from '@smm/shared'

// REVIEW F17: Vitest (SSR/node environment) must resolve `@smm/shared` and its feature subpaths to the TypeScript
// sources through the `@smm/source` condition, exactly like `node --conditions=@smm/source` and tsc do.
const FEATURES = ['accounts', 'drive', 'library', 'analytics', 'overview', 'calendar', 'create-post', 'monitoring', 'settings', 'session'] as const

describe('@smm/shared resolution', () => {
  it('the barrel resolves to source', () => {
    expect(PLATFORMS).toContain('tiktok')
    expect(TIME_ZONE_CATALOG.length).toBeGreaterThan(0)
  })

  it.each(FEATURES)('subpath @smm/shared/%s resolves', async (feature) => {
    const mod: unknown = await import(`@smm/shared/${feature}`)
    expect(mod).toBeTypeOf('object')
  })
})
