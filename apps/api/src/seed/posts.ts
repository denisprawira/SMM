import { defaultSettings } from '@smm/shared'
import { Prisma, type PrismaClient } from '../generated/prisma/client.js'
import type { SeedContext } from './context.js'
import { SEED_WORKSPACE_ID } from './identity.js'
import { ACCOUNT_ID, DRIVE_FILE_ID, monitoringFixture, PERSON_ID, type FixturePost } from './lib/monitoring-fixture.js'
import { nyInstant, parseNyDisplay } from './lib/time.js'

/** "11:02" → 662 seconds. */
const durationSeconds = (label: string) => {
  const [m, s] = label.split(':').map(Number) as [number, number]
  return m * 60 + s
}

/** Post-level schedule of the fixture (every target of a seeded post shares it); null = unscheduled draft. */
export const fixtureScheduledAt = (p: Pick<FixturePost, 'day' | 'minutes'>) =>
  p.day == null || p.minutes == null ? null : nyInstant(`2025-11-${String(p.day).padStart(2, '0')}`, p.minutes)

/**
 * Canonical posts + publish targets (DESIGN §9.4), the dataset Monitoring, Calendar, Overview, Create-post occupancy,
 * Drive "scheduled posts" and the session badge all read. `seq` is assigned explicitly so `seq DESC` reproduces the
 * mock's display order; the serial sequence is then moved past it for posts created at runtime.
 */
export async function seedPosts(prisma: PrismaClient, _ctx: SeedContext): Promise<void> {
  const fixture = monitoringFixture()
  const total = fixture.length

  const posts: Prisma.PostCreateManyInput[] = []
  const media: Prisma.PostMediaCreateManyInput[] = []
  const targets: Prisma.PublishTargetCreateManyInput[] = []
  const events: Prisma.TargetEventCreateManyInput[] = []

  for (const [index, p] of fixture.entries()) {
    const createdAt = parseNyDisplay(p.createdAt)
    const scheduledAt = fixtureScheduledAt(p)
    const ext = p.file.slice(p.file.lastIndexOf('.') + 1).toUpperCase()
    posts.push({
      id: p.id,
      seq: total - index,
      workspaceId: SEED_WORKSPACE_ID,
      title: p.title,
      tone: p.tone,
      timezone: 'America/New_York',
      sharedCaption: '',
      createdById: PERSON_ID[p.createdBy]!,
      createdAt,
    })
    media.push({
      postId: p.id,
      position: 0,
      driveFileId: DRIVE_FILE_ID[p.file] ?? `gen_${p.id.replace(/^post_/, '')}`,
      name: p.file,
      kind: 'video',
      durationSec: durationSeconds(p.duration),
      durationLabel: p.duration,
      sizeMb: p.sizeMb,
      width: null,
      height: null,
      format: ext,
    })
    for (const [position, t] of p.targets.entries()) {
      const publishedAt = t.status === 'published' && scheduledAt ? new Date(scheduledAt.getTime() + (t.publishedAfter ?? 1) * 60_000) : null
      targets.push({
        id: t.id,
        postId: p.id,
        workspaceId: SEED_WORKSPACE_ID,
        accountId: ACCOUNT_ID[t.account],
        platform: t.platform,
        position,
        status: t.status,
        scheduledAt,
        publishedAt,
        progress: t.status === 'processing' ? (t.progress ?? 0) : null,
        error: t.error ?? Prisma.DbNull,
        settings: defaultSettings(t.platform),
        caption: p.title,
        externalPostId: publishedAt ? `sbx_${t.id}` : null,
        queueJobId: null,
      })
      events.push({ targetId: t.id, type: 'created', at: createdAt, actorId: PERSON_ID[p.createdBy]! })
    }
  }

  // Insert in reverse display order (lowest seq first) — the explicit seq is what orders the list.
  await prisma.post.createMany({ data: [...posts].reverse() })
  await prisma.postMedia.createMany({ data: media })
  await prisma.publishTarget.createMany({ data: targets })
  await prisma.targetEvent.createMany({ data: events })
  await prisma.$executeRaw`SELECT setval(pg_get_serial_sequence('posts', 'seq'), (SELECT COALESCE(MAX(seq), 0) + 1 FROM posts), false)`
}
