import { ANALYTICS_PLATFORMS } from '@smm/shared/analytics'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { SeedContext } from './context.js'
import { SEED_WORKSPACE_ID } from './identity.js'
import { BEST_TIME_SLOTS, CONTENT_POST_ID, fixtureRows } from './lib/analytics-fixture.js'
import { isoDate, minutesAgo } from './lib/time.js'

/**
 * DESIGN §9.5. Account groups + members are seeded by the foundation (seed/canonical.ts); this adds the per-account
 * daily metrics, baselines, workspace rate series, calibration, content rows, sync states and best-time slots.
 */
export async function seedAnalytics(prisma: PrismaClient, ctx: SeedContext): Promise<void> {
  const workspaceId = SEED_WORKSPACE_ID
  const rows = fixtureRows()

  await prisma.metricDaily.createMany({ data: rows.metrics.map((m) => ({ ...m, workspaceId })) })
  await prisma.workspaceRateDaily.createMany({ data: rows.rates.map((r) => ({ ...r, workspaceId })) })
  await prisma.accountBaseline.createMany({ data: rows.baselines.map((b) => ({ ...b, workspaceId })) })
  await prisma.analyticsCalibration.create({ data: { ...rows.calibration, workspaceId } })

  // c1 links to the monitoring post `post_morning` (seeded by the posts package); link only when it exists so this
  // seed also runs on its own.
  const linkable = new Set((await prisma.post.findMany({ where: { id: { in: Object.values(CONTENT_POST_ID) } }, select: { id: true } })).map((p) => p.id))
  for (const c of rows.contents) {
    const postId = CONTENT_POST_ID[c.id]
    await prisma.contentInsight.create({
      data: {
        id: c.id,
        workspaceId,
        postId: postId && linkable.has(postId) ? postId : null,
        title: c.title,
        tone: c.tone,
        publishedOn: c.publishedOn,
        views: c.views,
        engRate: c.engRate,
        likes: c.likes,
        comments: c.comments,
        shares: c.shares,
        targets: { create: c.targets },
      },
    })
  }

  const lastSyncAt = minutesAgo(ctx.now, 14)
  await prisma.providerSyncState.createMany({ data: ANALYTICS_PLATFORMS.map((platform) => ({ workspaceId, platform, status: 'ok' as const, lastSyncAt, code: null })) })

  await prisma.bestTimeSlot.createMany({ data: BEST_TIME_SLOTS.map((s, position) => ({ workspaceId, position, date: isoDate(s.date), minutes: s.minutes, label: s.label })) })
}
