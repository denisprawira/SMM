import { createHash, randomBytes } from 'node:crypto'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { SeedContext } from './context.js'
import { sandboxTokenColumns } from './lib/tokens.js'
import { daysFromNow, hoursAgo } from './lib/time.js'

export const SEED_WORKSPACE_ID = 'ws_northwind'
export const OTHER_WORKSPACE_ID = 'ws_other'

/** Notification preferences (in-app, email, slack) for Maya — DESIGN §9.1. */
const PREFS: [string, boolean, boolean, boolean][] = [
  ['publish_failed', true, true, true],
  ['post_published', true, false, false],
  ['post_upcoming', false, false, false],
  ['account_reauth', true, true, true],
  ['drive_issue', true, true, false],
  ['weekly_summary', false, true, false],
  ['team_activity', true, false, false],
]

/** Workspace, team, invite, notification prefs, platform status and the tenancy fixture (DESIGN §9.1). */
export async function seedIdentity(prisma: PrismaClient, ctx: SeedContext) {
  const { now } = ctx
  await prisma.workspace.create({
    data: {
      id: SEED_WORKSPACE_ID,
      name: 'Northwind Studio',
      slug: 'northwind',
      planLabel: 'Pro plan',
      timeZone: 'America/New_York',
      weekStart: 'monday',
      autoRetry: true,
      stagger: true,
      requireApproval: true,
      slackChannel: '#social-ops',
      slackWorkspaceName: 'Northwind HQ',
      analyticsRefreshedAt: new Date(now.getTime() - 14 * 60_000),
      sandbox: { youtubeInsightsOutage: true, youtubeQuotaExhaustedUntil: '2025-11-22T08:00:00Z', uploadMbps: 80, oauthDelayMs: 2400, reconnectDelayMs: 1500 },
      createdAt: new Date('2025-01-06T15:00:00Z'),
    },
  })

  const team: { id: string; name: string; email: string; role: 'owner' | 'admin' | 'editor' | 'contributor' | 'viewer'; access: 'all' | string[]; lastActiveAt: Date; removedAt?: Date }[] = [
    { id: 'usr_maya', name: 'Maya Rahman', email: 'maya@northwind.studio', role: 'owner', access: 'all', lastActiveAt: now },
    { id: 'usr_lena', name: 'Lena Ortiz', email: 'lena@northwind.studio', role: 'editor', access: ['acc_tt_lena', 'acc_ig_lena', 'acc_ig_studio', 'acc_tt_studio'], lastActiveAt: hoursAgo(now, 2) },
    { id: 'usr_sam', name: 'Sam Chen', email: 'sam@northwind.studio', role: 'admin', access: 'all', lastActiveAt: new Date('2025-11-20T15:00:00Z') },
    { id: 'usr_priya', name: 'Priya Nair', email: 'priya@freelance.co', role: 'contributor', access: ['acc_ig_studio', 'acc_ig_shop'], lastActiveAt: new Date('2025-11-17T17:00:00Z') },
    { id: 'usr_jonas', name: 'Jonas Weber', email: 'jonas@northwind.studio', role: 'viewer', access: 'all', lastActiveAt: new Date('2025-11-12T17:00:00Z') },
    // Removed member: keeps authorship (Monitoring "by Daniel Okafor"), not listed, not counted.
    { id: 'usr_daniel', name: 'Daniel Okafor', email: 'daniel@northwind.studio', role: 'editor', access: 'all', lastActiveAt: new Date('2025-11-15T17:00:00Z'), removedAt: new Date('2025-11-16T15:00:00Z') },
  ]
  for (const [i, m] of team.entries()) {
    const createdAt = new Date(Date.UTC(2025, 0, 6 + i * 7, 15))
    await prisma.user.create({ data: { id: m.id, name: m.name, email: m.email, lastActiveAt: m.lastActiveAt, createdAt, timeZone: 'workspace', dateFormat: 'mdy-12' } })
    await prisma.membership.create({
      data: {
        workspaceId: SEED_WORKSPACE_ID,
        userId: m.id,
        role: m.role,
        accessAll: m.access === 'all',
        accessAccountIds: m.access === 'all' ? [] : m.access,
        createdAt,
        removedAt: m.removedAt ?? null,
      },
    })
  }

  await prisma.invite.create({
    data: {
      id: 'inv_alex',
      workspaceId: SEED_WORKSPACE_ID,
      email: 'alex@agency.io',
      role: 'editor',
      accessAll: false,
      accessAccountIds: ['acc_tt_studio', 'acc_ig_studio', 'acc_fb_studio'],
      invitedById: 'usr_maya',
      invitedAt: new Date('2025-11-20T15:00:00Z'),
      lastSentAt: new Date('2025-11-20T15:00:00Z'),
      tokenHash: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('hex'),
    },
  })

  await prisma.notificationPreference.createMany({
    data: PREFS.map(([eventId, inApp, email, slack]) => ({ userId: 'usr_maya', workspaceId: SEED_WORKSPACE_ID, eventId, inApp, email, slack })),
  })

  await prisma.platformStatus.createMany({
    data: [
      { platform: 'tiktok', health: 'operational', label: 'Operational' },
      { platform: 'instagram', health: 'operational', label: 'Operational' },
      { platform: 'facebook', health: 'operational', label: 'Operational' },
      { platform: 'youtube', health: 'degraded', label: 'Degraded — uploads slower than usual' },
    ],
  })

  // Tenancy fixture: a second workspace Maya must never see (e2e asserts 404s against it).
  await prisma.workspace.create({ data: { id: OTHER_WORKSPACE_ID, name: 'Other Co', slug: 'other-co', createdAt: new Date('2025-03-03T15:00:00Z') } })
  await prisma.user.create({ data: { id: 'usr_other', name: 'Olivia Other', email: 'olivia@other.co', lastActiveAt: now, createdAt: new Date('2025-03-03T15:00:00Z') } })
  await prisma.membership.create({ data: { workspaceId: OTHER_WORKSPACE_ID, userId: 'usr_other', role: 'owner', createdAt: new Date('2025-03-03T15:00:00Z') } })
  await prisma.socialAccount.create({
    data: {
      id: 'acc_other_tt',
      workspaceId: OTHER_WORKSPACE_ID,
      platform: 'tiktok',
      externalId: 'sbx_acc_other_tt',
      name: 'Other Co',
      handle: '@other.co',
      initials: 'OC',
      accountType: 'Business',
      status: 'connected',
      audienceCount: 1200,
      profileUrl: 'https://www.tiktok.com/@other.co',
      position: 0,
      lastSyncedAt: now,
      ...sandboxTokenColumns(ctx.cipher, 'social_accounts', 'acc_other_tt', daysFromNow(now, 50)),
    },
  })
}
