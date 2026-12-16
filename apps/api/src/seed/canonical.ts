import type { Platform } from '@smm/shared'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { SeedContext } from './context.js'
import { SEED_WORKSPACE_ID } from './identity.js'
import { daysFromNow, minutesAgo } from './lib/time.js'
import { sandboxTokenColumns } from './lib/tokens.js'

/**
 * Rows several packages reference, seeded by the foundation so wave-1 packages never wait for each other's seeds
 * (REVIEW F9): the 9 social accounts exactly as DESIGN §9.2 (identity, status, audience, sync/token times,
 * encrypted sandbox tokens, sandbox flags, the pending TikTok connection's OAuth state) and the analytics account
 * groups of §9.5. Package seeds (accounts.ts, analytics.ts, posts.ts…) add their own data on top and must not
 * re-insert these rows.
 */

type Acc = {
  id: string
  platform: Platform
  name: string
  handle: string
  initials: string
  accountType: string
  status: 'connected' | 'reauth' | 'disconnected' | 'connecting'
  audienceCount: number | null
  audienceTz: string
  profileUrl: string | null
  /** minutes before now, or an absolute instant */
  lastSynced: number | Date | null
  /** token expiry; null = no tokens stored */
  tokenExpires: 'standard' | Date | null
  sandbox?: { permissionRevoked?: boolean; tokenRefreshFails?: boolean }
  disconnected?: { at: Date; by: string }
}

const NY = 'America/New_York'

/** Positions 0–8 in this order (the accounts mock SEED order). */
export const CANONICAL_ACCOUNTS = (now: Date): Acc[] => [
  { id: 'acc_tt_studio', platform: 'tiktok', name: 'Northwind Studio', handle: '@northwind.studio', initials: 'NS', accountType: 'Business', status: 'connected', audienceCount: 182_000, audienceTz: NY, profileUrl: 'https://www.tiktok.com/@northwind.studio', lastSynced: 4, tokenExpires: 'standard' },
  { id: 'acc_tt_lena', platform: 'tiktok', name: 'Lena Ortiz', handle: '@lena.makes', initials: 'LO', accountType: 'Creator', status: 'connecting', audienceCount: null, audienceTz: NY, profileUrl: null, lastSynced: null, tokenExpires: null },
  { id: 'acc_ig_studio', platform: 'instagram', name: 'Northwind Studio', handle: '@northwind.studio', initials: 'NS', accountType: 'Business', status: 'connected', audienceCount: 96_400, audienceTz: NY, profileUrl: 'https://www.instagram.com/northwind.studio/', lastSynced: 4, tokenExpires: 'standard' },
  { id: 'acc_ig_shop', platform: 'instagram', name: 'Northwind Shop', handle: '@northwind.shop', initials: 'SH', accountType: 'Business', status: 'reauth', audienceCount: 24_100, audienceTz: NY, profileUrl: 'https://www.instagram.com/northwind.shop/', lastSynced: 30, tokenExpires: daysFromNow(now, 2), sandbox: { tokenRefreshFails: true } },
  { id: 'acc_ig_lena', platform: 'instagram', name: 'Lena Ortiz', handle: '@lena.makes', initials: 'LO', accountType: 'Creator', status: 'connected', audienceCount: 38_700, audienceTz: 'America/Chicago', profileUrl: null, lastSynced: 11, tokenExpires: 'standard' },
  { id: 'acc_fb_studio', platform: 'facebook', name: 'Northwind Studio', handle: 'facebook.com/northwindstudio', initials: 'NS', accountType: 'Page', status: 'connected', audienceCount: 41_200, audienceTz: NY, profileUrl: 'https://www.facebook.com/', lastSynced: 6, tokenExpires: 'standard', sandbox: { permissionRevoked: true } },
  { id: 'acc_fb_outlet', platform: 'facebook', name: 'Northwind Outlet', handle: 'facebook.com/northwindoutlet', initials: 'NO', accountType: 'Page', status: 'reauth', audienceCount: 8_900, audienceTz: NY, profileUrl: null, lastSynced: new Date('2025-11-18T17:00:00Z'), tokenExpires: new Date('2025-11-18T17:00:00Z'), sandbox: { tokenRefreshFails: true } },
  { id: 'acc_yt_studio', platform: 'youtube', name: 'Northwind Studio', handle: '@northwindstudio', initials: 'NS', accountType: 'Channel', status: 'connected', audienceCount: 58_900, audienceTz: 'America/Los_Angeles', profileUrl: 'https://www.youtube.com/', lastSynced: 9, tokenExpires: 'standard' },
  { id: 'acc_yt_archive', platform: 'youtube', name: 'Northwind Archive', handle: '@northwind-archive', initials: 'NA', accountType: 'Brand channel', status: 'disconnected', audienceCount: 3_200, audienceTz: 'America/Los_Angeles', profileUrl: null, lastSynced: new Date('2025-11-02T15:00:00Z'), tokenExpires: null, disconnected: { at: new Date('2025-11-02T15:00:00Z'), by: 'usr_maya' } },
]

/** Analytics / Overview filter keys (position order) and their member accounts — DESIGN §9.5. */
export const CANONICAL_ACCOUNT_GROUPS: { key: string; label: string; platforms: Platform[]; members: string[] }[] = [
  { key: 'northwind.studio', label: '@northwind.studio', platforms: ['tiktok', 'instagram'], members: ['acc_tt_studio', 'acc_ig_studio'] },
  { key: 'northwind.shop', label: '@northwind.shop', platforms: ['instagram'], members: ['acc_ig_shop'] },
  { key: 'northwind-yt', label: 'Northwind Studio (YouTube)', platforms: ['youtube'], members: ['acc_yt_studio'] },
  { key: 'northwind-fb', label: 'Northwind Studio (Facebook)', platforms: ['facebook'], members: ['acc_fb_studio'] },
  // Connected yesterday, nothing published yet → "Not enough data yet".
  { key: 'northwind.kids', label: '@northwind.kids', platforms: ['tiktok'], members: [] },
]

export async function seedCanonicalAccounts(prisma: PrismaClient, ctx: SeedContext) {
  const { now, cipher } = ctx
  for (const [position, a] of CANONICAL_ACCOUNTS(now).entries()) {
    const expires = a.tokenExpires === 'standard' ? daysFromNow(now, 50) : a.tokenExpires
    await prisma.socialAccount.create({
      data: {
        id: a.id,
        workspaceId: SEED_WORKSPACE_ID,
        platform: a.platform,
        externalId: a.status === 'connecting' ? null : `sbx_${a.id}`,
        name: a.name,
        handle: a.handle,
        initials: a.initials,
        accountType: a.accountType,
        status: a.status,
        audienceCount: a.audienceCount,
        audienceTz: a.audienceTz,
        profileUrl: a.profileUrl,
        providerMeta: a.sandbox ? { sandbox: a.sandbox } : {},
        lastSyncedAt: a.lastSynced === null ? null : typeof a.lastSynced === 'number' ? minutesAgo(now, a.lastSynced) : a.lastSynced,
        disconnectedAt: a.disconnected?.at ?? null,
        disconnectedById: a.disconnected?.by ?? null,
        position,
        createdAt: new Date(Date.UTC(2025, 2, 3 + position, 15)),
        ...(expires ? sandboxTokenColumns(cipher, 'social_accounts', a.id, expires) : {}),
      },
    })
  }
  // The seeded pending TikTok card stays pending until cancelled: its state never expires and no sandbox
  // completion job is enqueued for it.
  await prisma.oAuthState.create({
    data: {
      id: 'seed_state_acc_tt_lena_0000000000000',
      purpose: 'account_connect',
      platform: 'tiktok',
      workspaceId: SEED_WORKSPACE_ID,
      userId: 'usr_maya',
      payload: { pendingAccountId: 'acc_tt_lena' },
      createdAt: minutesAgo(now, 1),
      expiresAt: new Date('2099-01-01T00:00:00Z'),
    },
  })
}

export async function seedAccountGroups(prisma: PrismaClient) {
  for (const [position, g] of CANONICAL_ACCOUNT_GROUPS.entries()) {
    await prisma.accountGroup.create({
      data: {
        workspaceId: SEED_WORKSPACE_ID,
        key: g.key,
        label: g.label,
        platforms: g.platforms,
        position,
        members: { create: g.members.map((accountId) => ({ accountId })) },
      },
    })
  }
}
