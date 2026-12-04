import { Injectable } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import {
  accountDisplayLabel,
  canBeShort,
  defaultSettings,
  formatDuration,
  isCatalogTimeZone,
  mediaCompat,
  minutesInZone,
  zonedInstant,
} from '@smm/shared'
import { DraftShapeSchema, postTitle, scheduleError, targetIssues, type CreatePostBody, type Draft, type DraftShape, type ScheduleResult } from '@smm/shared/create-post'
import { isLocalMediaId } from '@smm/shared/drive'
import { Prisma, type MediaKind, type PublishStatus, type ThumbnailTone } from '../../generated/prisma/client.js'
import { AppConfig } from '../../config/env.js'
import { AppError, unprocessable } from '../../common/app-errors.js'
import { canAccessAccount, type RequestContext } from '../../common/request-context.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { LocalMediaService } from '../drive/local-media.service.js'
import { PublishScheduler } from '../publishing/core/publish-scheduler.service.js'

const BLANK_DRAFT: DraftShape = {
  mediaIds: [], targetIds: [], caption: '', settings: {}, schedule: null, visited: [],
}
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000
const newId = (prefix: 'post_' | 'job_') => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 16)}`

function resultMode(post: { createdAt: Date; targets: { scheduledAt: Date | null }[] }): 'now' | 'schedule' {
  const first = post.targets.flatMap((t) => (t.scheduledAt ? [t.scheduledAt] : [])).sort((a, b) => a.getTime() - b.getTime())[0]
  return first?.getTime() === post.createdAt.getTime() ? 'now' : 'schedule'
}

/** Draft persistence and post creation (#40–#42). */
@Injectable()
export class CreatePostService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly scheduler: PublishScheduler,
    private readonly localMedia: LocalMediaService,
    private readonly cfg: AppConfig,
  ) {}

  /** #40 — return saved data plus the flow's saved-draft UI flags. */
  async current(ctx: Pick<RequestContext, 'userId' | 'workspaceId'>): Promise<Draft> {
    const row = await this.prisma.postDraft.findUnique({ where: { userId_workspaceId: { userId: ctx.userId, workspaceId: ctx.workspaceId } } })
    const parsed = row ? DraftShapeSchema.safeParse(row.data) : null
    return { ...(parsed?.success ? parsed.data : BLANK_DRAFT), showErrors: false, touched: !!row }
  }

  /** #41 — store only the shape; UI validation flags are never persisted. */
  async save(ctx: Pick<RequestContext, 'userId' | 'workspaceId'>, draft: DraftShape) {
    const savedAt = this.clock.now()
    await this.prisma.postDraft.upsert({
      where: { userId_workspaceId: { userId: ctx.userId, workspaceId: ctx.workspaceId } },
      create: { userId: ctx.userId, workspaceId: ctx.workspaceId, data: draft as Prisma.InputJsonValue, updatedAt: savedAt },
      update: { data: draft as Prisma.InputJsonValue, updatedAt: savedAt },
    })
    return { ok: true as const, savedAt: savedAt.toISOString() }
  }

  /** #42 — validate all references and create one independently scheduled target per selected account. */
  async create(ctx: RequestContext, body: CreatePostBody, idempotencyKey: string | undefined): Promise<ScheduleResult> {
    if (!idempotencyKey || idempotencyKey.length > 200) throw AppError.of('VALIDATION_FAILED', 'An Idempotency-Key header is required.')
    const now = this.clock.now()
    const existing = await this.findIdempotent(ctx.workspaceId, idempotencyKey)
    if (existing && now.getTime() - existing.createdAt.getTime() < IDEMPOTENCY_TTL_MS) return this.scheduleResult(existing)
    if (existing) await this.prisma.post.updateMany({ where: { id: existing.id, idempotencyKey }, data: { idempotencyKey: null } })

    const draft = body.draft
    if (draft.mediaIds.length < 1) throw unprocessable('Choose at least one media file.')
    if (draft.targetIds.length < 1) throw unprocessable('Choose at least one account.')
    if (body.mode === 'schedule' && (!draft.schedule || draft.schedule.mode !== 'schedule')) throw unprocessable('Pick a time to schedule this post.')
    if (body.mode === 'now' && draft.schedule && draft.schedule.mode !== 'now') throw unprocessable('The selected publish mode changed. Review the schedule and try again.')

    const workspace = await this.prisma.workspace.findUniqueOrThrow({ where: { id: ctx.workspaceId }, select: { timeZone: true, requireApproval: true } })
    const localIds = draft.mediaIds.filter(isLocalMediaId)
    const driveIds = draft.mediaIds.filter((id) => !isLocalMediaId(id))
    const drive = await this.prisma.driveConnection.findUnique({ where: { workspaceId: ctx.workspaceId }, select: { id: true, connected: true } })
    if (driveIds.length > 0 && !drive?.connected) throw AppError.of('DRIVE_NOT_CONNECTED', 'Google Drive is not connected. Connect it to use your media.')

    const [localFiles, driveFiles] = await Promise.all([
      localIds.length > 0 ? this.localMedia.findManyByIds(ctx.workspaceId, localIds) : [],
      driveIds.length > 0 && drive ? this.prisma.driveFile.findMany({ where: { connectionId: drive.id, driveId: { in: driveIds }, trashed: false } }) : [],
    ])
    if (localFiles.length !== new Set(localIds).size) throw unprocessable('One or more uploaded files are no longer available.')
    if (driveFiles.length !== new Set(driveIds).size) throw AppError.of('FILE_NOT_IN_DRIVE', 'One or more selected files are no longer available in Google Drive.')

    type MediaSpec = { id: string; name: string; kind: MediaKind; tone: ThumbnailTone; durationSec: number | null; sizeBytes: bigint; width: number; height: number; format: string }
    const fileById = new Map<string, MediaSpec>([
      ...localFiles.map((f): [string, MediaSpec] => [f.id, { id: f.id, name: f.name, kind: f.kind, tone: f.tone, durationSec: f.durationSec, sizeBytes: f.sizeBytes, width: f.width, height: f.height, format: f.format }]),
      ...driveFiles.map((f): [string, MediaSpec] => [f.driveId, { id: f.driveId, name: f.name, kind: f.kind, tone: f.tone, durationSec: f.durationSec, sizeBytes: f.sizeBytes, width: f.width, height: f.height, format: f.format }]),
    ])
    const media = draft.mediaIds.map((id) => fileById.get(id)!)
    const imagePost = media[0]!.kind === 'image'
    if ((imagePost && (media.length > 10 || media.some((file) => file.kind !== 'image'))) || (!imagePost && (media.length !== 1 || media[0]!.kind !== 'video'))) {
      throw unprocessable('Choose one video or a carousel of 1–10 images.')
    }

    const accounts = await this.prisma.socialAccount.findMany({ where: { id: { in: draft.targetIds }, workspaceId: ctx.workspaceId, deletedAt: null } })
    const accountById = new Map(accounts.map((a) => [a.id, a]))
    for (const id of draft.targetIds) {
      const account = accountById.get(id)
      if (!account || account.status !== 'connected') throw unprocessable('Every selected account must be connected before scheduling.')
      if (!canAccessAccount(ctx, id)) throw AppError.of('ACCOUNT_ACCESS_DENIED', 'You don’t have access to one of the selected accounts.')
    }

    const schedule = draft.schedule
    const timezone = schedule?.timezone ?? workspace.timeZone
    if (!isCatalogTimeZone(timezone)) throw unprocessable('Choose a supported time zone.')
    let baseAt = now
    if (body.mode === 'schedule') {
      const selected = schedule!
      if (scheduleError(selected, now.getTime())) throw AppError.of('IN_THE_PAST', 'Pick a time in the future.')
      const candidate = zonedInstant(selected.date, selected.minutes, timezone)
      baseAt = candidate
    }

    const mediaWarnings = new Map(media.map((file) => [file.id, mediaCompat(file)]))
    const targetErrors: { accountId: string; errors: string[] }[] = []
    const targetSettings = new Map<string, ReturnType<typeof defaultSettings>>()
    for (const account of accounts) {
      if (!draft.targetIds.includes(account.id)) continue
      const facts = media.map((file) => ({ kind: file.kind, durationSec: file.durationSec, width: file.width, height: file.height }))
      const unsupported = facts.some((file) => mediaCompat(file).unsupported.includes(account.platform))
      const rawSettings = draft.settings[account.id]
      const resolvedSettings = rawSettings ?? defaultSettings(account.platform, { ...facts[0]!, aspect: mediaWarnings.get(media[0]!.id)?.aspect })
      // The current picker values are sandbox labels, not YouTube IDs. Until it can resolve real IDs,
      // sanitize live targets so labels like "fall-2025" never reach playlistItems.insert.
      const settings = this.cfg.providerMode === 'live' && resolvedSettings.platform === 'youtube'
        ? { ...resolvedSettings, playlist: 'none' }
        : resolvedSettings
      const errors: string[] = []
      if (settings.platform !== account.platform) errors.push('Target settings don’t match this account.')
      const checkedDraft = { ...draft, settings: { ...draft.settings, [account.id]: settings } }
      errors.push(...targetIssues(checkedDraft, account.id).errors)
      if (settings.platform === 'youtube') {
        if (settings.publishAs === 'short' && !canBeShort({ ...facts[0]!, aspect: mediaWarnings.get(media[0]!.id)?.aspect })) errors.push('This video can’t be published as a YouTube Short.')
        if (settings.thumbnailId) {
          const thumbnail = isLocalMediaId(settings.thumbnailId)
            ? await this.prisma.localMedia.findFirst({ where: { id: settings.thumbnailId, workspaceId: ctx.workspaceId, kind: 'image' }, select: { id: true } })
            : drive?.connected
              ? await this.prisma.driveFile.findFirst({ where: { connectionId: drive.id, driveId: settings.thumbnailId, trashed: false, kind: 'image' }, select: { driveId: true } })
              : null
          if (!thumbnail) errors.push('Choose a thumbnail from Google Drive or your uploaded images.')
        }
      }
      if (unsupported) errors.push('This media isn’t supported by the selected platform.')
      if (errors.length) targetErrors.push({ accountId: account.id, errors })
      targetSettings.set(account.id, settings)
    }
    if (targetErrors.length) throw unprocessable('Fix the highlighted target errors before scheduling.', { targets: targetErrors })

    const approvalRequired = ctx.role === 'contributor' && workspace.requireApproval
    const status: PublishStatus = approvalRequired ? 'draft' : body.mode === 'now' ? 'processing' : 'scheduled'
    const postId = newId('post_')
    const title = postTitle(media.map((file) => file.name))
    const targetRows = draft.targetIds.map((accountId, position) => {
      const account = accountById.get(accountId)!
      const offset = body.mode === 'schedule' && schedule!.stagger ? (schedule!.offsets[accountId] ?? 0) : 0
      const scheduledAt = new Date(baseAt.getTime() + offset * 60_000)
      const settings = targetSettings.get(accountId)!
      const caption = settings.platform === 'youtube' ? settings.description ?? draft.caption : ('caption' in settings ? settings.caption : null) ?? draft.caption
      return {
        id: newId('job_'), workspaceId: ctx.workspaceId, accountId, platform: account.platform, position,
        status, scheduledAt, scheduleVersion: 0, attempt: 0, retried: false,
        settings: settings as Prisma.InputJsonValue, caption,
      }
    })

    let created: Awaited<ReturnType<CreatePostService['findIdempotent']>> = null
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const post = await tx.post.create({
          data: {
            id: postId, workspaceId: ctx.workspaceId, title, tone: media[0]!.tone, timezone,
            sharedCaption: draft.caption, createdById: ctx.userId, createdAt: now,
            approvalStatus: approvalRequired ? 'pending' : null, idempotencyKey,
            media: { create: media.map((file, position) => ({
              position, driveFileId: file.id, name: file.name, kind: file.kind,
              durationSec: file.durationSec, durationLabel: file.durationSec == null ? '' : formatDuration(file.durationSec),
              sizeMb: Number(file.sizeBytes) / 1e6, width: file.width, height: file.height, format: file.format,
            })) },
            targets: { create: targetRows },
          },
          include: {
            targets: {
              orderBy: { position: 'asc' },
              select: { id: true, accountId: true, platform: true, scheduledAt: true, account: { select: { name: true, handle: true, platform: true } } },
            },
          },
        })
        await tx.targetEvent.createMany({ data: post.targets.map((target) => ({ targetId: target.id, type: 'created', at: now, actorId: ctx.userId, meta: { status } })) })
        await tx.postDraft.deleteMany({ where: { userId: ctx.userId, workspaceId: ctx.workspaceId } })
        return post
      })
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.findIdempotent(ctx.workspaceId, idempotencyKey)
        if (raced) return this.scheduleResult(raced)
      }
      throw error
    }
    await this.scheduler.armMany(targetRows.map((target) => ({ ...target, pausedReason: null, queueJobId: null })))
    return this.scheduleResult(created)
  }

  private findIdempotent(workspaceId: string, idempotencyKey: string) {
    return this.prisma.post.findFirst({
      where: { workspaceId, idempotencyKey },
      include: { targets: { orderBy: { position: 'asc' }, select: { id: true, accountId: true, platform: true, scheduledAt: true, account: { select: { name: true, handle: true, platform: true } } } } },
    })
  }

  private scheduleResult(post: NonNullable<Awaited<ReturnType<CreatePostService['findIdempotent']>>>): ScheduleResult {
    return {
      title: post.title,
      mode: resultMode(post),
      jobs: post.targets.map((target) => ({
        id: target.id,
        accountId: target.accountId,
        platform: target.platform,
        label: accountDisplayLabel(target.account),
        at: target.scheduledAt?.toISOString() ?? null,
        minutes: target.scheduledAt ? minutesInZone(target.scheduledAt, post.timezone) : null,
      })),
    }
  }
}
