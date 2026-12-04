import type { Platform } from '@smm/shared'
import { describe, expect, it } from 'vitest'
import { packMetaRefresh, unpackMetaRefresh } from '../../providers/live/meta/oauth.live.js'
import { facebookProfileFromPage, instagramProfileFromUser, metaReauthOn } from '../../providers/live/meta/profile.live.js'
import { tiktokProfileFromUser } from '../../providers/live/tiktok/profile.live.js'
import { youtubeProfileFromChannel } from '../../providers/live/youtube/profile.live.js'
import { ProviderError } from '../../providers/provider-errors.js'
import { OAUTH_POOL, pickSandboxIdentity, sandboxAudience, sandboxExternalId } from '../../providers/sandbox/oauth.sandbox.js'
import { CANONICAL_ACCOUNTS } from '../../seed/canonical.js'
import { audienceLabel, lastSyncLabel, toAccountDto, type AccountRow } from './account-format.js'

const NOW = new Date('2025-11-21T15:40:00.000Z')
const FMT = { now: NOW, timeZone: 'America/New_York' }
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000)

const row = (over: Partial<AccountRow>): AccountRow => ({
  id: 'acc_x',
  platform: 'tiktok',
  name: 'Northwind Studio',
  handle: '@northwind.studio',
  initials: 'NS',
  accountType: 'Business',
  status: 'connected',
  reconnecting: false,
  syncing: false,
  audienceCount: 182_000,
  audienceTz: 'America/New_York',
  profileUrl: null,
  lastSyncedAt: minutesAgo(4),
  tokenExpiresAt: null,
  disconnectedAt: null,
  providerMeta: {},
  disconnectedBy: null,
  ...over,
})

describe('lastSyncLabel', () => {
  it.each([
    ['Synced just now', { lastSyncedAt: new Date(NOW.getTime() - 30_000) }],
    ['Synced 4 min ago', { lastSyncedAt: minutesAgo(4) }],
    ['Synced 59 min ago', { lastSyncedAt: minutesAgo(59) }],
    ['Synced 1h ago', { lastSyncedAt: minutesAgo(60) }],
    ['Synced 23h ago', { lastSyncedAt: minutesAgo(23 * 60 + 59) }],
    ['Synced Nov 20', { lastSyncedAt: minutesAgo(24 * 60) }],
    ['Waiting for TikTok approval…', { status: 'connecting' as const }],
    ['Waiting for Instagram approval…', { status: 'connecting' as const, reconnecting: true, platform: 'instagram' as Platform }],
    ['Syncing…', { syncing: true }],
    ['Token expires in 2 days', { status: 'reauth' as const, tokenExpiresAt: new Date(NOW.getTime() + 2 * 86_400_000) }],
    ['Token expires in 1 day', { status: 'reauth' as const, tokenExpiresAt: new Date(NOW.getTime() + 3_600_000) }],
    ['Token expired Nov 18', { status: 'reauth' as const, tokenExpiresAt: new Date('2025-11-18T17:00:00Z') }],
    ['Disconnected by Maya · Nov 2', { status: 'disconnected' as const, disconnectedAt: new Date('2025-11-02T15:00:00Z'), disconnectedBy: { name: 'Maya Rahman' } }],
  ])('%s', (expected, over) => {
    expect(lastSyncLabel(row(over), FMT)).toBe(expected)
  })

  it('dates use the workspace zone (Nov 21 01:00 UTC is still Nov 20 in New York)', () => {
    expect(lastSyncLabel(row({ status: 'disconnected', disconnectedAt: new Date('2025-11-21T01:00:00Z'), disconnectedBy: { name: 'Sam Chen' } }), FMT)).toBe('Disconnected by Sam · Nov 20')
  })
})

describe('audienceLabel', () => {
  it.each([
    [182_000, 'tiktok', '182K followers'],
    [96_400, 'instagram', '96.4K followers'],
    [58_900, 'youtube', '58.9K subscribers'],
    [3_200, 'youtube', '3.2K subscribers'],
    [0, 'instagram', '0 followers'],
    [null, 'tiktok', '—'],
  ] as const)('%s %s → %s', (count, platform, expected) => {
    expect(audienceLabel({ audienceCount: count, platform })).toBe(expected)
  })
})

/** The 9 Figma cards, built from the canonical seed rows exactly as the API formats them. */
describe('seed cards', () => {
  const expected: Record<string, [lastSync: string, audience: string, warning: boolean]> = {
    acc_tt_studio: ['Synced 4 min ago', '182K followers', false],
    acc_tt_lena: ['Waiting for TikTok approval…', '—', false],
    acc_ig_studio: ['Synced 4 min ago', '96.4K followers', false],
    acc_ig_shop: ['Token expires in 2 days', '24.1K followers', true],
    acc_ig_lena: ['Synced 11 min ago', '38.7K followers', false],
    acc_fb_studio: ['Synced 6 min ago', '41.2K followers', false],
    acc_fb_outlet: ['Token expired Nov 18', '8.9K followers', true],
    acc_yt_studio: ['Synced 9 min ago', '58.9K subscribers', false],
    acc_yt_archive: ['Disconnected by Maya · Nov 2', '3.2K subscribers', false],
  }
  for (const a of CANONICAL_ACCOUNTS(NOW)) {
    it(a.id, () => {
      const dto = toAccountDto(
        row({
          ...a,
          lastSyncedAt: a.lastSynced === null ? null : typeof a.lastSynced === 'number' ? minutesAgo(a.lastSynced) : a.lastSynced,
          tokenExpiresAt: a.tokenExpires === 'standard' ? new Date(NOW.getTime() + 50 * 86_400_000) : a.tokenExpires,
          disconnectedAt: a.disconnected?.at ?? null,
          disconnectedBy: a.disconnected ? { name: 'Maya Rahman' } : null,
        }),
        false,
        FMT,
      )
      expect([dto.lastSync, dto.audience, dto.lastSyncWarning]).toEqual(expected[a.id])
    })
  }
})

describe('sandbox OAuth pool (mock pickOAuthIdentity)', () => {
  it('Instagram connects as Northwind Lookbook first', () => {
    const id = pickSandboxIdentity('instagram', ['@northwind.studio', '@northwind.shop', '@lena.makes'])
    expect(id).toMatchObject({ name: 'Northwind Lookbook', handle: '@northwind.lookbook', initials: 'LB', accountType: 'Creator' })
    expect(audienceLabel({ platform: 'instagram', audienceCount: sandboxAudience('instagram', id.handle) })).toBe('8.2K followers')
  })

  it('skips taken handles, then suffixes the first entry once the pool is exhausted', () => {
    expect(pickSandboxIdentity('tiktok', ['@northwind.studio', '@lena.makes', '@northwind.shop']).handle).toBe('@northwind.outlet')
    const taken = ['@northwindstudio', '@northwind-archive', ...OAUTH_POOL.youtube.map((p) => p.handle)]
    const next = pickSandboxIdentity('youtube', taken)
    expect(next).toMatchObject({ name: 'Lena Ortiz 5', handle: '@lenamakes5', audienceCount: 0 })
    expect(audienceLabel({ platform: 'youtube', audienceCount: sandboxAudience('youtube', next.handle) })).toBe('0 subscribers')
  })

  it('external ids are stable per platform + handle', () => {
    expect(sandboxExternalId('instagram', '@northwind.lookbook')).toBe('sbx_instagram_northwind-lookbook')
    expect(sandboxExternalId('facebook', 'facebook.com/northwindshop')).toBe('sbx_facebook_facebook-com-northwindshop')
  })
})

describe('live profile mappers', () => {
  it('TikTok user', () => {
    expect(tiktokProfileFromUser({ open_id: 'oid', display_name: 'Northwind Shop', username: 'northwind.shop', follower_count: 12_400 })).toMatchObject({
      externalId: 'oid',
      name: 'Northwind Shop',
      handle: '@northwind.shop',
      initials: 'NS',
      audienceCount: 12_400,
      profileUrl: 'https://www.tiktok.com/@northwind.shop',
    })
  })

  it('YouTube channel (hidden subscriber count → unknown)', () => {
    const p = youtubeProfileFromChannel({ id: 'UC1', snippet: { title: 'Northwind Studio', customUrl: '@northwindstudio' }, statistics: { subscriberCount: '58900' }, contentDetails: { relatedPlaylists: { uploads: 'UU1' } } })
    expect(p).toMatchObject({ externalId: 'UC1', handle: '@northwindstudio', audienceCount: 58_900, profileUrl: 'https://www.youtube.com/@northwindstudio', meta: { uploadsPlaylistId: 'UU1' } })
    expect(youtubeProfileFromChannel({ id: 'UC2', snippet: { title: 'X' }, statistics: { hiddenSubscriberCount: true } }).audienceCount).toBeNull()
  })

  it('Facebook Page and its Instagram account', () => {
    expect(facebookProfileFromPage({ id: '42', name: 'Northwind Outlet', username: 'northwindoutlet', followers_count: 8_900 }, 'u1')).toMatchObject({
      handle: 'facebook.com/northwindoutlet',
      accountType: 'Page',
      audienceCount: 8_900,
      meta: { platform: 'facebook', pageId: '42', metaUserId: 'u1' },
    })
    expect(instagramProfileFromUser({ id: '17', username: 'northwind.shop', name: 'Northwind Shop', followers_count: 24_100 }, '42', 'u1')).toMatchObject({
      handle: '@northwind.shop',
      profileUrl: 'https://www.instagram.com/northwind.shop/',
      meta: { platform: 'instagram', igUserId: '17', pageId: '42' },
    })
  })

  it('Meta refresh token packs the Page id with the user token', () => {
    expect(unpackMetaRefresh(packMetaRefresh('42', 'EAAB-user'))).toEqual({ pageId: '42', userToken: 'EAAB-user' })
    expect(unpackMetaRefresh('plain')).toEqual({ pageId: null, userToken: 'plain' })
  })

  it('Graph error 190 means the user must log in again', () => {
    const invalid = new ProviderError('ERR_PLATFORM_REJECTED', false, {}, 400, '{"error":{"message":"Session has expired","type":"OAuthException","code":190}}')
    expect(() => metaReauthOn(invalid)).toThrow(expect.objectContaining({ code: 'ERR_REAUTH_REQUIRED' }))
    const other = new ProviderError('ERR_PLATFORM_REJECTED', false, {}, 400, '{"error":{"code":100}}')
    expect(() => metaReauthOn(other)).toThrow(expect.objectContaining({ code: 'ERR_PLATFORM_REJECTED' }))
  })
})
