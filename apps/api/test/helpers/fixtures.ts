import type { Platform, PublishStatus } from '@smm/shared'
import type { PrismaService } from '../../src/infra/prisma/prisma.service.js'
import { Prisma } from '../../src/generated/prisma/client.js'

/**
 * Small hand-made rows for tests that must not depend on later packages' seeds. Use ids with an `_fx_` infix so they
 * never collide with the canonical seed. A target's account must be in the post's workspace (DB trigger
 * `publish_targets_same_workspace`).
 */
export async function fixtureAccount(
  prisma: PrismaService,
  a: { id: string; platform: Platform; workspaceId?: string; status?: 'connected' | 'reauth' | 'disconnected' | 'connecting'; name?: string; handle?: string },
) {
  const workspaceId = a.workspaceId ?? 'ws_northwind'
  // `position` is unique per workspace; fixtures go after every seeded account.
  const last = await prisma.socialAccount.aggregate({ where: { workspaceId }, _max: { position: true } })
  return prisma.socialAccount.create({
    data: {
      id: a.id,
      workspaceId,
      platform: a.platform,
      externalId: `sbx_${a.id}`,
      name: a.name ?? `Fixture ${a.platform}`,
      handle: a.handle ?? `@${a.id}`,
      initials: 'FX',
      accountType: 'Business',
      status: a.status ?? 'connected',
      position: Math.max(100, (last._max.position ?? -1) + 1),
    },
  })
}

export type FixtureTarget = {
  id: string
  accountId: string
  platform: Platform
  status: PublishStatus
  scheduledAt?: Date | null
  publishedAt?: Date | null
  progress?: number | null
  error?: object | null
  cancelledFrom?: PublishStatus | null
  externalPostId?: string | null
  pausedReason?: 'drive_disconnected' | 'account_disconnected' | null
}

export async function fixturePost(
  prisma: PrismaService,
  p: { id: string; workspaceId?: string; title?: string; timezone?: string; createdById?: string; deletedAt?: Date | null; targets: FixtureTarget[] },
) {
  const workspaceId = p.workspaceId ?? 'ws_northwind'
  return prisma.post.create({
    data: {
      id: p.id,
      workspaceId,
      title: p.title ?? `Fixture ${p.id}`,
      tone: 'ocean',
      timezone: p.timezone ?? 'America/New_York',
      createdById: p.createdById ?? 'usr_maya',
      createdAt: new Date('2025-11-18T21:12:00Z'),
      deletedAt: p.deletedAt ?? null,
      media: { create: { position: 0, driveFileId: `gen_${p.id}`, name: `${p.id}.mp4`, kind: 'video', durationSec: 42, durationLabel: '0:42', sizeMb: 248, format: 'MP4' } },
      targets: {
        create: p.targets.map((t, i) => ({
          id: t.id,
          workspaceId,
          accountId: t.accountId,
          platform: t.platform,
          position: i,
          status: t.status,
          scheduledAt: t.scheduledAt ?? null,
          publishedAt: t.publishedAt ?? null,
          progress: t.progress ?? null,
          error: t.error ?? Prisma.DbNull,
          cancelledFrom: t.cancelledFrom ?? null,
          externalPostId: t.externalPostId ?? null,
          pausedReason: t.pausedReason ?? null,
        })),
      },
    },
  })
}
