import {
  accountDisplayLabel,
  calendarTzLabel,
  dateInZone,
  formatMonthDayTimeIn,
  JobErrorSchema,
  minutesInZone,
  wallClock,
  type CalendarPost,
  type CalendarStatus,
  type CalendarTarget,
  type JobError,
  type JobPost,
  type JobTarget,
  type OutcomeItem,
  type Platform,
} from '@smm/shared'
import type { Prisma } from '../../../generated/prisma/client.js'

/** Prisma include that every post DTO mapper expects. */
export const POST_DTO_INCLUDE = {
  media: { orderBy: { position: 'asc' } },
  targets: { orderBy: { position: 'asc' }, include: { account: true } },
  createdBy: true,
} as const satisfies Prisma.PostInclude

export type PostWithRelations = Prisma.PostGetPayload<{ include: typeof POST_DTO_INCLUDE }>
export type TargetWithAccount = PostWithRelations['targets'][number]

/** Stored `publish_targets.error` → JobError (null when absent or malformed). */
export function parseJobError(raw: unknown): JobError | null {
  if (raw == null) return null
  const r = JobErrorSchema.safeParse(raw)
  return r.success ? r.data : null
}

/** Earliest schedule among a post's targets (the post-level time Monitoring shows); null = unscheduled. */
export function postScheduledAt(post: Pick<PostWithRelations, 'targets'>): Date | null {
  let min: Date | null = null
  for (const t of post.targets) if (t.scheduledAt && (!min || t.scheduledAt < min)) min = t.scheduledAt
  return min
}

/* ── Calendar ──────────────────────────────────────────────────────── */

export function toCalendarTarget(t: TargetWithAccount, timezone: string): CalendarTarget | null {
  if (t.status === 'cancelled' || !t.scheduledAt) return null
  const error = t.status === 'failed' ? parseJobError(t.error)?.short : undefined
  return {
    id: t.id,
    accountId: t.accountId,
    platform: t.platform as Platform,
    handle: accountDisplayLabel(t.account),
    status: t.status as CalendarStatus,
    at: wallClock(t.scheduledAt, timezone),
    ...(error ? { error } : {}),
  }
}

/** Post → Calendar DTO: every non-cancelled timed target, wall clock in the post's zone, zone as picker label. */
export function toCalendarPost(post: PostWithRelations): CalendarPost {
  const media = post.media[0]
  return {
    id: post.id,
    title: post.title,
    fileName: media?.name ?? '',
    tone: post.tone,
    kind: media?.kind ?? 'video',
    timezone: calendarTzLabel(post.timezone),
    targets: post.targets.map((t) => toCalendarTarget(t, post.timezone)).filter((t): t is CalendarTarget => t !== null),
  }
}

/* ── Monitoring ────────────────────────────────────────────────────── */

export function toJobTarget(t: TargetWithAccount): JobTarget {
  const error = parseJobError(t.error)
  const publishedAfter = t.status === 'published' && t.publishedAt && t.scheduledAt ? Math.round((t.publishedAt.getTime() - t.scheduledAt.getTime()) / 60_000) : undefined
  return {
    id: t.id,
    account: t.accountId,
    platform: t.platform as Platform,
    status: t.status,
    ...(publishedAfter !== undefined ? { publishedAfter } : {}),
    ...(t.status === 'processing' && t.progress != null ? { progress: t.progress } : {}),
    ...(error ? { error } : {}),
    ...(t.retried ? { retried: true } : {}),
    ...(t.cancelledFrom ? { cancelledFrom: t.cancelledFrom } : {}),
    ...(t.publishedAt ? { publishedAt: t.publishedAt.toISOString() } : {}),
    accountHandle: accountDisplayLabel(t.account),
    accountUrl: t.account.profileUrl ?? '',
    ...(t.pausedReason ? { pausedReason: t.pausedReason } : {}),
  }
}

/** Post → Monitoring DTO. Day/minutes/createdAt are rendered in the workspace zone `tz`. */
export function toJobPost(post: PostWithRelations, tz: string, targets: TargetWithAccount[] = post.targets): JobPost {
  const media = post.media[0]
  const scheduledAt = postScheduledAt(post)
  return {
    id: post.id,
    title: post.title,
    file: media?.name ?? '',
    duration: media?.durationLabel ?? '',
    sizeMb: media?.sizeMb ?? 0,
    tone: post.tone,
    day: scheduledAt ? Number(dateInZone(scheduledAt, tz).slice(8)) : null,
    minutes: scheduledAt ? minutesInZone(scheduledAt, tz) : null,
    createdAt: formatMonthDayTimeIn(post.createdAt, tz),
    createdBy: post.createdBy.name,
    targets: targets.map(toJobTarget),
    scheduledAt: scheduledAt ? scheduledAt.toISOString() : null,
    createdAtIso: post.createdAt.toISOString(),
  }
}

export const outcomeItem = (t: { id: string; platform: string; post: { title: string } }): OutcomeItem => ({ id: t.id, title: t.post.title, platform: t.platform as Platform })
