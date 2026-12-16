import { Injectable } from '@nestjs/common'
import { calendarTzIana, TIME_ZONE_CATALOG, wallClock, zoneLabel, wallClockInstant, WALL_CLOCK_RE, type CalendarPost, type Outcome, type PublishStatus } from '@smm/shared'
import { AppError, badRequest, invalidTransition, notFound } from '../../../common/app-errors.js'
import { canAccessAccount, type RequestContext } from '../../../common/request-context.js'
import { ClockService } from '../../../infra/clock/clock.service.js'
import { PrismaService } from '../../../infra/prisma/prisma.service.js'
import { Prisma } from '../../../generated/prisma/client.js'
import { PublishScheduler, type ArmableTarget } from './publish-scheduler.service.js'
import { outcomeItem, POST_DTO_INCLUDE, toCalendarPost, type PostWithRelations } from './target-dto.js'

/** Who triggered a transition: a request context, or the system (jobs) with just a workspace. */
export type Actor = Pick<RequestContext, 'userId' | 'workspaceId' | 'role' | 'accessAll' | 'accessAccountIds'>

export type ScheduleChange = { targetId: string; at: string }

/** One worker run of a target (= the publish job's data). */
export type PublishRun = { targetId: string; attempt: number; armSeq: number }

const MOVABLE: PublishStatus[] = ['scheduled', 'draft', 'failed']
const BULK_LIMIT = 500

type TargetRow = Prisma.PublishTargetGetPayload<{ include: { post: { select: { title: true } } } }>
type Armed = ArmableTarget & { queueJobId: string | null }

const postNotFound = (id: string) => notFound(`No post with id “${id}”.`)
const accessDenied = () => AppError.of('ACCOUNT_ACCESS_DENIED', 'You don’t have access to one of this post’s accounts.')

/** Post-level actions need access to every target's account (Settings › Team "access"). */
export function assertPostAccess(ctx: Actor, post: { targets: { accountId: string }[] }) {
  if (post.targets.some((t) => !canAccessAccount(ctx, t.accountId))) throw accessDenied()
}

/**
 * Every user-driven target status change (DESIGN §7.4). Each runs in one transaction with conditional
 * `updateMany` (current status in the WHERE) so concurrent requests are safe, writes `TargetEvent`s, and only after
 * commit touches the queues through `PublishScheduler`.
 *
 * Access: bulk actions silently skip targets on accounts the caller can't access (reported as unchanged); post
 * actions need access to every target of the post (403 ACCOUNT_ACCESS_DENIED). Foreign-workspace ids → 404/skip.
 */
@Injectable()
export class TargetTransitionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly scheduler: PublishScheduler,
  ) {}

  /* ── Bulk target actions (Monitoring, Overview) ─────────────────── */

  /**
   * `failed` → `processing` (attempt+1, progress 0, retried); armed immediately. Ineligible ids are skipped, and so is
   * a failed target whose platform post exists (`externalPostId`). `committedAt` is cleared: the worker only writes
   * `failed` once it knows the irreversible call did not take effect.
   */
  async retryTargets(ctx: Actor, ids: string[]): Promise<Outcome> {
    const now = this.clock.now()
    const rows = (await this.loadTargets(ctx, ids, ['failed'])).filter((t) => canAccessAccount(ctx, t.accountId))
    const changed = await this.prisma.$transaction(async (tx) => {
      const out: TargetRow[] = []
      for (const t of rows) {
        const r = await tx.publishTarget.updateMany({
          where: { id: t.id, status: 'failed', externalPostId: null },
          data: { status: 'processing', progress: 0, bytesTransferred: 0n, retried: true, attempt: { increment: 1 }, pausedReason: null, queueJobId: null, committedAt: null },
        })
        if (!r.count) continue
        out.push(t)
        await tx.targetEvent.create({ data: { targetId: t.id, type: 'retry_requested', at: now, actorId: ctx.userId, meta: { attempt: t.attempt + 1 } } })
      }
      return out
    })
    for (const t of changed) await this.scheduler.arm({ ...t, status: 'processing', attempt: t.attempt + 1, pausedReason: null })
    return { changed: this.inOrder(ids, changed).map(outcomeItem) }
  }

  /**
   * `scheduled | processing | failed` → `cancelled` (remembering `cancelledFrom`). Processing uploads are asked to
   * stop; once the worker passed the commit point (`committedAt`/`externalPostId` set) the target is left alone.
   */
  async cancelTargets(ctx: Actor, ids: string[]): Promise<Outcome> {
    const now = this.clock.now()
    const rows = (await this.loadTargets(ctx, ids, ['scheduled', 'processing', 'failed'])).filter((t) => canAccessAccount(ctx, t.accountId))
    const changed = await this.prisma.$transaction(async (tx) => {
      const out: TargetRow[] = []
      for (const t of rows) {
        // Past the commit point (worker set committedAt / externalPostId) the platform post exists: no cancel.
        const r = await tx.publishTarget.updateMany({
          where: { id: t.id, status: t.status, externalPostId: null, committedAt: null },
          data: { status: 'cancelled', cancelledFrom: t.status, progress: null, queueJobId: null },
        })
        if (!r.count) continue
        out.push(t)
        await tx.targetEvent.create({ data: { targetId: t.id, type: 'cancelled', at: now, actorId: ctx.userId, meta: { from: t.status } } })
      }
      return out
    })
    for (const t of changed) {
      await this.scheduler.disarm(t)
      if (t.status === 'processing') await this.scheduler.signalCancel(t.id, t.attempt)
    }
    return { changed: this.inOrder(ids, changed).map(outcomeItem) }
  }

  /** `cancelled` → back to `cancelledFrom` (processing restarts with attempt+1; overdue scheduled runs now). */
  async restoreTargets(ctx: Actor, ids: string[]): Promise<Outcome> {
    const now = this.clock.now()
    const rows = (await this.loadTargets(ctx, ids, ['cancelled'])).filter((t) => t.cancelledFrom && canAccessAccount(ctx, t.accountId))
    const changed = await this.prisma.$transaction(async (tx) => {
      const out: Armed[] = []
      const items: TargetRow[] = []
      for (const t of rows) {
        const to = t.cancelledFrom!
        const r = await tx.publishTarget.updateMany({
          where: { id: t.id, status: 'cancelled', externalPostId: null },
          data: { status: to, cancelledFrom: null, progress: null, queueJobId: null, ...(to === 'processing' ? { attempt: { increment: 1 } } : {}) },
        })
        if (!r.count) continue
        items.push(t)
        out.push({ ...t, status: to, attempt: to === 'processing' ? t.attempt + 1 : t.attempt, queueJobId: null })
        await tx.targetEvent.create({ data: { targetId: t.id, type: 'restored', at: now, actorId: ctx.userId, meta: { to } } })
      }
      return { out, items }
    })
    await this.scheduler.armMany(changed.out)
    return { changed: this.inOrder(ids, changed.items).map(outcomeItem) }
  }

  /* ── Post actions (Calendar) ─────────────────────────────────────── */

  /**
   * Move targets to new wall-clock times (in `tz` when given, else the post's zone). A zone change recomputes every
   * movable timed target from its wall clock in the new zone. Failed targets that move become scheduled again.
   */
  async reschedulePost(ctx: Actor, postId: string, changes: ScheduleChange[], tz?: string): Promise<CalendarPost> {
    const post = await this.loadPost(ctx, postId)
    const zone = tz === undefined ? post.timezone : calendarTzIana(tz)
    if (!zone) throw badRequest(`Unknown time zone “${tz}”. Pick one of: ${TIME_ZONE_CATALOG.map((t) => zoneLabel(t.iana)).join(', ')}.`)
    const zoneChanged = zone !== post.timezone
    if (changes.length === 0 && tz === undefined) throw badRequest('Nothing to change: send at least one target time or a time zone.')

    const byId = new Map(post.targets.map((t) => [t.id, t]))
    for (const c of changes) {
      if (!byId.has(c.targetId)) throw badRequest(`Target “${c.targetId}” doesn’t belong to this post.`)
      if (!WALL_CLOCK_RE.test(c.at) || !wallClockInstant(c.at, zone)) throw badRequest(`“${c.at}” isn’t a valid time (expected YYYY-MM-DDTHH:mm).`)
    }
    const movable = post.targets.filter((t) => MOVABLE.includes(t.status))
    if (movable.length === 0) throw invalidTransition('Every target has already gone out')
    for (const c of changes) if (!MOVABLE.includes(byId.get(c.targetId)!.status)) throw invalidTransition('That target has already gone out and can’t be moved.')
    assertPostAccess(ctx, post)

    // Final instant per moved target.
    const moves = new Map<string, Date>()
    // Zone change: scheduled/draft targets keep their wall clock in the new zone. Failed targets only move when they
    // are in `changes` (a past failure recomputed into the past would otherwise block every zone change).
    if (zoneChanged)
      for (const t of movable) if (t.scheduledAt && t.status !== 'failed') moves.set(t.id, wallClockInstant(wallClock(t.scheduledAt, post.timezone), zone)!)
    for (const c of changes) moves.set(c.targetId, wallClockInstant(c.at, zone)!)
    const nowMs = this.clock.nowMs()
    for (const [, at] of moves) if (at.getTime() < nowMs) throw AppError.of('IN_THE_PAST', 'Can’t move into the past')

    const now = this.clock.now()
    const old = post.targets.filter((t) => moves.has(t.id))
    await this.prisma.$transaction(async (tx) => {
      if (zoneChanged) await tx.post.update({ where: { id: post.id }, data: { timezone: zone } })
      for (const t of old) {
        const to = moves.get(t.id)!
        const r = await tx.publishTarget.updateMany({
          where: { id: t.id, status: { in: MOVABLE } },
          data: { scheduledAt: to, scheduleVersion: { increment: 1 }, queueJobId: null, ...(t.status === 'failed' ? { status: 'scheduled', error: Prisma.DbNull } : {}) },
        })
        if (!r.count) throw invalidTransition('That target has already gone out and can’t be moved.')
        await tx.targetEvent.create({
          data: { targetId: t.id, type: 'rescheduled', at: now, actorId: ctx.userId, meta: { from: t.scheduledAt?.toISOString() ?? null, to: to.toISOString() } },
        })
      }
    })
    for (const t of old) await this.scheduler.disarm(t)
    const fresh = await this.loadPost(ctx, postId)
    await this.scheduler.armMany(fresh.targets.filter((t) => moves.has(t.id)))
    return toCalendarPost(fresh)
  }

  /** Soft delete. Statuses are kept so restore is exact; armed jobs are removed, in-flight uploads asked to stop. */
  async deletePost(ctx: Actor, postId: string): Promise<CalendarPost> {
    const post = await this.loadPost(ctx, postId)
    assertPostAccess(ctx, post)
    const dto = toCalendarPost(post)
    const now = this.clock.now()
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.post.updateMany({ where: { id: post.id, deletedAt: null }, data: { deletedAt: now } })
      if (!r.count) throw postNotFound(postId)
      await tx.publishTarget.updateMany({ where: { postId: post.id }, data: { queueJobId: null } })
      await tx.targetEvent.createMany({ data: post.targets.map((t) => ({ targetId: t.id, type: 'deleted' as const, at: now, actorId: ctx.userId })) })
    })
    for (const t of post.targets) {
      await this.scheduler.disarm(t)
      if (t.status === 'processing') await this.scheduler.signalCancel(t.id, t.attempt)
    }
    return dto
  }

  /** Undo a delete: scheduled targets are re-armed (overdue → now), processing restarts with attempt+1. */
  async restorePost(ctx: Actor, postId: string): Promise<CalendarPost> {
    const post = await this.prisma.post.findFirst({ where: { id: postId, workspaceId: ctx.workspaceId }, include: POST_DTO_INCLUDE })
    if (!post) throw postNotFound(postId)
    if (!post.deletedAt) throw AppError.of('CONFLICT', 'This post isn’t deleted.')
    assertPostAccess(ctx, post)
    const now = this.clock.now()
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.post.updateMany({ where: { id: post.id, deletedAt: { not: null } }, data: { deletedAt: null } })
      if (!r.count) throw AppError.of('CONFLICT', 'This post isn’t deleted.')
      await tx.publishTarget.updateMany({ where: { postId: post.id, status: 'processing' }, data: { attempt: { increment: 1 }, queueJobId: null } })
      await tx.targetEvent.createMany({ data: post.targets.map((t) => ({ targetId: t.id, type: 'undeleted' as const, at: now, actorId: ctx.userId })) })
    })
    const fresh = await this.loadPost(ctx, postId)
    await this.scheduler.armMany(fresh.targets)
    return toCalendarPost(fresh)
  }

  /** Retry a post's failed targets: due ones go to processing now, future ones back to scheduled. */
  async retryPost(ctx: Actor, postId: string): Promise<CalendarPost> {
    const post = await this.loadPost(ctx, postId)
    const failed = post.targets.filter((t) => t.status === 'failed' && !t.externalPostId)
    if (failed.length === 0) throw invalidTransition('There’s nothing to retry on this post.')
    assertPostAccess(ctx, post)
    const now = this.clock.now()
    await this.prisma.$transaction(async (tx) => {
      for (const t of failed) {
        const due = !t.scheduledAt || t.scheduledAt.getTime() <= now.getTime()
        const r = await tx.publishTarget.updateMany({
          where: { id: t.id, status: 'failed', externalPostId: null },
          data: due
            ? { status: 'processing', progress: 0, bytesTransferred: 0n, retried: true, attempt: { increment: 1 }, pausedReason: null, queueJobId: null, committedAt: null }
            : { status: 'scheduled', error: Prisma.DbNull, scheduleVersion: { increment: 1 }, queueJobId: null, committedAt: null },
        })
        if (!r.count) continue
        await tx.targetEvent.create({ data: { targetId: t.id, type: due ? 'retry_requested' : 'scheduled', at: now, actorId: ctx.userId, meta: {} } })
      }
    })
    const fresh = await this.loadPost(ctx, postId)
    await this.scheduler.armMany(fresh.targets.filter((t) => failed.some((f) => f.id === t.id)))
    return toCalendarPost(fresh)
  }

  /** Approval: `draft` targets with a time → `scheduled` + armed. */
  async approvePost(ctx: Actor, postId: string): Promise<CalendarPost> {
    const post = await this.loadPost(ctx, postId)
    const drafts = post.targets.filter((t) => t.status === 'draft' && t.scheduledAt)
    if (drafts.length === 0) throw invalidTransition('This post has nothing waiting for approval.')
    assertPostAccess(ctx, post)
    const now = this.clock.now()
    await this.prisma.$transaction(async (tx) => {
      await tx.post.update({ where: { id: post.id }, data: { approvalStatus: 'approved' } })
      for (const t of drafts) {
        const r = await tx.publishTarget.updateMany({ where: { id: t.id, status: 'draft' }, data: { status: 'scheduled', scheduleVersion: { increment: 1 }, queueJobId: null } })
        if (r.count) await tx.targetEvent.create({ data: { targetId: t.id, type: 'scheduled', at: now, actorId: ctx.userId, meta: { approved: true } } })
      }
    })
    const fresh = await this.loadPost(ctx, postId)
    await this.scheduler.armMany(fresh.targets.filter((t) => drafts.some((d) => d.id === t.id)))
    return toCalendarPost(fresh)
  }

  /* ── Pause / resume (Drive and account connections) ─────────────── */

  /** Drive disconnected: every scheduled target with Drive media gets `pausedReason=drive_disconnected`. */
  async pauseForDrive(workspaceId: string, actorId: string | null = null): Promise<number> {
    const targets = await this.prisma.publishTarget.findMany({
      where: { workspaceId, status: 'scheduled', pausedReason: null, post: { deletedAt: null, media: { some: { NOT: { driveFileId: { startsWith: 'loc_' } } } } } },
    })
    return this.pause(targets, 'drive_disconnected', actorId)
  }

  /** Drive reconnected: clear the Drive pause (targets whose account is disconnected stay paused for that). */
  async resumeForDrive(workspaceId: string, actorId: string | null = null): Promise<number> {
    const targets = await this.prisma.publishTarget.findMany({ where: { workspaceId, pausedReason: 'drive_disconnected' }, include: { account: { select: { status: true } } } })
    return this.resume(targets, (t) => (t.account.status === 'disconnected' ? 'account_disconnected' : null), actorId)
  }

  /** Account disconnected: its scheduled targets get `pausedReason=account_disconnected`. */
  async pauseForAccount(accountId: string, actorId: string | null = null): Promise<number> {
    const targets = await this.prisma.publishTarget.findMany({ where: { accountId, status: 'scheduled', pausedReason: null, post: { deletedAt: null } } })
    return this.pause(targets, 'account_disconnected', actorId)
  }

  /** Account reconnected: clear the account pause (unless the Drive is disconnected). */
  async resumeForAccount(accountId: string, actorId: string | null = null): Promise<number> {
    const targets = await this.prisma.publishTarget.findMany({ where: { accountId, pausedReason: 'account_disconnected' } })
    if (targets.length === 0) return 0
    const drive = await this.prisma.driveConnection.findUnique({ where: { workspaceId: targets[0]!.workspaceId }, select: { connected: true } })
    return this.resume(targets, () => (drive && !drive.connected ? 'drive_disconnected' : null), actorId)
  }

  /* ── Worker-facing (publish pipeline, DESIGN §7.5 / REVIEW F4, W5-1) ── */

  /**
   * Commit point: call right before the irreversible provider call (TikTok final init/chunk, IG `media_publish`, FB
   * `finish`, YouTube's last PUT). Marks `committedAt` only while this run still owns a processing target of a live
   * post (`armSeq` + `attempt` match). Postgres serialises it with `cancelTargets` (which requires `committedAt IS NULL`),
   * so exactly one of the two wins.
   * - `'commit'`: go ahead (event `committed`; `providerState` merged when given — store the provider id here).
   * - `'resume'`: an earlier run of this attempt already committed — poll the provider's status, never call again.
   * - `'lost'`: cancelled, deleted, superseded or not processing — do not publish.
   */
  async commitPoint(run: PublishRun, providerState?: Record<string, unknown>): Promise<'commit' | 'resume' | 'lost'> {
    const now = this.clock.now()
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ committedAt: Date | null; providerState: Prisma.JsonValue }[]>`
        SELECT t."committedAt", t."providerState" FROM publish_targets t JOIN posts p ON p.id = t."postId"
        WHERE t.id = ${run.targetId} AND t.status = 'processing' AND t.attempt = ${run.attempt} AND t."armSeq" = ${run.armSeq}
          AND p."deletedAt" IS NULL
        FOR UPDATE OF t`
      const row = rows[0]
      if (!row) return 'lost'
      if (row.committedAt) return 'resume'
      const state = { ...(row.providerState as object | null), ...providerState }
      await tx.publishTarget.update({ where: { id: run.targetId }, data: { committedAt: now, providerState: state as Prisma.InputJsonValue } })
      await tx.targetEvent.create({ data: { targetId: run.targetId, type: 'committed', at: now, meta: { attempt: run.attempt } } })
      return 'commit'
    })
  }

  /**
   * The platform accepted the post: persist its id unconditionally and publish the target. A target cancelled
   * meanwhile (or a stale run whose target moved on) still becomes `published` — the post is live — with event
   * `published_after_cancel`. Returns the previous status, or null when the target is already published/unknown.
   */
  async markPublished(run: Pick<PublishRun, 'targetId' | 'attempt'>, r: { externalPostId: string; externalUrl?: string | null }): Promise<PublishStatus | null> {
    const now = this.clock.now()
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: PublishStatus }[]>`SELECT status FROM publish_targets WHERE id = ${run.targetId} FOR UPDATE`
      const from = rows[0]?.status
      if (!from) return null
      await tx.publishTarget.update({
        where: { id: run.targetId },
        data: {
          externalPostId: r.externalPostId,
          ...(r.externalUrl !== undefined ? { externalUrl: r.externalUrl } : {}),
          ...(from === 'published'
            ? {}
            : { status: 'published', publishedAt: now, progress: null, cancelledFrom: null, pausedReason: null, queueJobId: null, committedAt: null }),
        },
      })
      if (from === 'published') return null
      const late = from !== 'processing'
      await tx.targetEvent.create({
        data: { targetId: run.targetId, type: late ? 'published_after_cancel' : 'published', at: now, meta: { attempt: run.attempt, externalPostId: r.externalPostId, ...(late ? { from } : {}) } },
      })
      return from
    })
  }

  /* ── Helpers ─────────────────────────────────────────────────────── */

  private async pause(targets: Armed[], reason: 'drive_disconnected' | 'account_disconnected', actorId: string | null) {
    if (targets.length === 0) return 0
    const now = this.clock.now()
    const ids = targets.map((t) => t.id)
    await this.prisma.$transaction(async (tx) => {
      await tx.publishTarget.updateMany({ where: { id: { in: ids }, pausedReason: null }, data: { pausedReason: reason, queueJobId: null } })
      await tx.targetEvent.createMany({ data: ids.map((id) => ({ targetId: id, type: 'paused' as const, at: now, actorId, meta: { reason } })) })
    })
    for (const t of targets) await this.scheduler.disarm(t)
    return targets.length
  }

  private async resume<T extends Armed>(targets: T[], next: (t: T) => 'drive_disconnected' | 'account_disconnected' | null, actorId: string | null) {
    const now = this.clock.now()
    const resumed: Armed[] = []
    await this.prisma.$transaction(async (tx) => {
      for (const t of targets) {
        const reason = next(t)
        await tx.publishTarget.update({ where: { id: t.id }, data: { pausedReason: reason } })
        if (reason === null) {
          resumed.push({ ...t, pausedReason: null })
          await tx.targetEvent.create({ data: { targetId: t.id, type: 'resumed', at: now, actorId, meta: {} } })
        }
      }
    })
    await this.scheduler.armMany(resumed)
    return resumed.length
  }

  /** Non-deleted post of the caller's workspace with DTO relations, or 404. */
  async loadPost(ctx: Pick<Actor, 'workspaceId'>, postId: string): Promise<PostWithRelations> {
    const post = await this.prisma.post.findFirst({ where: { id: postId, workspaceId: ctx.workspaceId, deletedAt: null }, include: POST_DTO_INCLUDE })
    if (!post) throw postNotFound(postId)
    return post
  }

  private loadTargets(ctx: Actor, ids: string[], statuses: PublishStatus[]): Promise<TargetRow[]> {
    const unique = [...new Set(ids)].slice(0, BULK_LIMIT)
    return this.prisma.publishTarget.findMany({
      where: { id: { in: unique }, workspaceId: ctx.workspaceId, status: { in: statuses }, post: { deletedAt: null } },
      include: { post: { select: { title: true } } },
    })
  }

  private inOrder<T extends { id: string }>(ids: string[], rows: T[]) {
    const index = new Map(ids.map((id, i) => [id, i] as const))
    return [...rows].sort((a, b) => (index.get(a.id) ?? 0) - (index.get(b.id) ?? 0))
  }
}
