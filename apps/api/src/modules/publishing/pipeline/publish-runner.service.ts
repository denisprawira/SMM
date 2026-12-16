import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { defaultSettings, TargetSettingsSchema, type MediaKind, type Platform, type TargetSettings } from '@smm/shared'
import { isLocalMediaId } from '@smm/shared/drive'
import { DelayedError, UnrecoverableError, type Job } from 'bullmq'
import { AppConfig } from '../../../config/env.js'
import { Prisma } from '../../../generated/prisma/client.js'
import { ClockService } from '../../../infra/clock/clock.service.js'
import { PrismaService } from '../../../infra/prisma/prisma.service.js'
import type { PublishJobData } from '../../../infra/queue/queue-names.js'
import { CancelledError, isProviderError, ProviderError } from '../../../providers/provider-errors.js'
import { DRIVE_PROVIDER, PUBLISHERS, type DriveCreds, type DriveItem, type DriveProvider, type PublishMedia, type PublisherProvider, type PublishResult } from '../../../providers/provider.types.js'
import { SandboxScenarioService } from '../../../providers/sandbox/scenario.js'
import { TokenService } from '../../../providers/token.service.js'
import { PublishScheduler } from '../core/publish-scheduler.service.js'
import { TargetTransitionsService, type PublishRun } from '../core/target-transitions.service.js'
import { AccountLocks, busyDelay } from './account-locks.js'
import { compatError, decideFailure, MAX_HOLDS, unconfirmedFailure, type FailureDecision } from './failure.js'
import { MEDIA_TOKEN_TTL_MS, signMediaToken } from '../../drive/media-token.js'
import { LocalMediaService } from '../../drive/local-media.service.js'
import type { PipelineContext } from './publisher-kit.js'
import { ProgressThrottle } from './upload-progress.js'

/** How a run ended (returned as the BullMQ job result, handy in tests and logs). */
export type RunOutcome = 'stale' | 'published' | 'paused' | 'cancelled' | 'interrupted'

/** A publisher that needs a per-account start rate (live TikTok: 6 `init` calls per minute per user token). */
export type RateLimitedPublisher = PublisherProvider & { readonly accountRatePerMinute?: number }

/** `worker.close()` waits this long for uploads in flight, then aborts them; they resume after restart (§7.7). */
export const SHUTDOWN_GRACE_MS = 25_000
/** Provider rate-limit responses delay the job (not an attempt) at most this many times. */
const MAX_RATE_DELAYS = 10
const RATE_DELAY_DEFAULT_MS = 60_000

type Loaded = NonNullable<Awaited<ReturnType<PublishRunner['load']>>>
type RunState = { committed: boolean; phase: 'preflight' | 'publish'; lock: string | null; published: PublishResult | null }

/** Internal: preflight found a disconnected account/Drive → the target goes back to `scheduled`, paused. */
class PauseSignal extends Error {
  constructor(readonly reason: 'drive_disconnected' | 'account_disconnected') {
    super(reason)
  }
}

const MIME: Record<string, string> = { MP4: 'video/mp4', MOV: 'video/quicktime', M4V: 'video/x-m4v', WEBM: 'video/webm', JPG: 'image/jpeg', JPEG: 'image/jpeg', PNG: 'image/png', WEBP: 'image/webp', GIF: 'image/gif' }
const mimeFor = (format: string, kind: MediaKind) => MIME[format.toUpperCase()] ?? (kind === 'video' ? 'video/mp4' : 'image/jpeg')
const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const isDriveDisconnected = (e: unknown) => (e as { code?: unknown } | null)?.code === 'DRIVE_NOT_CONNECTED'
const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)))

/** Stored settings (may be `{}` or partial) → full settings for the platform. */
export function resolveSettings(raw: unknown, platform: Platform, media?: PublishMedia): TargetSettings {
  const parsed = TargetSettingsSchema.safeParse(raw)
  if (parsed.success && parsed.data.platform === platform) return parsed.data
  const base = defaultSettings(platform, media ? { kind: media.kind, durationSec: media.durationSec ?? null, width: media.width ?? null, height: media.height ?? null } : null)
  const merged = TargetSettingsSchema.safeParse({ ...base, ...asObject(raw), platform })
  return merged.success ? merged.data : base
}

/** Caption the platform receives: the target's resolved caption, else its settings override, else the post's. */
export function resolveCaption(t: { caption: string | null }, settings: TargetSettings, post: { sharedCaption: string; title: string }) {
  if (t.caption) return t.caption
  const own = settings.platform === 'youtube' ? settings.description : settings.caption
  return own ?? (post.sharedCaption || post.title)
}

/**
 * One publish job, end to end (DESIGN §7.3 claim + §7.5 steps 1–6). Never writes the commit/publish columns itself:
 * `TargetTransitionsService.commitPoint` / `markPublished` do (§0 note 8). Every status write is conditional on this
 * run still owning the target (`status=processing`, `attempt`, `armSeq`), so a cancel, delete or newer arm always wins.
 */
@Injectable()
export class PublishRunner implements OnModuleDestroy {
  private readonly logger = new Logger('PublishWorker')
  private readonly inflight = new Set<AbortController>()
  /** Events already written per run (a delayed job re-runs preflight; its events are written once). */
  private readonly written = new Map<string, Set<string>>()
  private shuttingDown = false

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly cfg: AppConfig,
    private readonly transitions: TargetTransitionsService,
    private readonly scheduler: PublishScheduler,
    private readonly tokens: TokenService,
    private readonly locks: AccountLocks,
    private readonly localMedia: LocalMediaService,
    @Inject(PUBLISHERS) private readonly publishers: Record<Platform, PublisherProvider>,
    @Inject(DRIVE_PROVIDER) private readonly drive: DriveProvider,
  ) {}

  onModuleDestroy() {
    this.shuttingDown = true
    if (this.inflight.size === 0) return
    // Workers close next (BullExplorer.onModuleDestroy) and wait for active jobs: give uploads 25 s, then abort them.
    // An aborted run completes without touching the target, and recovery resumes it after the restart.
    setTimeout(() => {
      for (const ac of this.inflight) ac.abort(new Error('Worker shutting down'))
    }, SHUTDOWN_GRACE_MS).unref()
  }

  async run(job: Job<PublishJobData>, token: string | undefined): Promise<RunOutcome> {
    const claimed = await this.claim(job.data)
    if (!claimed) return 'stale'
    const run: PublishRun = { targetId: claimed.id, attempt: claimed.attempt, armSeq: job.data.armSeq }
    const key = `${run.targetId}:${run.attempt}:${run.armSeq}:${job.attemptsMade}`
    const rs: RunState = { committed: claimed.committedAt !== null, phase: 'preflight', lock: null, published: null }
    const ac = new AbortController()
    this.inflight.add(ac)
    let loaded: Loaded | null = null
    try {
      await this.eventOnce(key, run, 'queued', { attempt: run.attempt, armSeq: run.armSeq, try: job.attemptsMade })
      loaded = await this.load(run.targetId)
      if (!loaded) return 'stale'
      const { target, account, drive } = loaded
      const post = target.post
      const publisher = this.publishers[target.platform]

      // 2. Preflight. A resumed run (past the commit point) skips the checks that would pause or fail it: the
      //    platform may already have the post, so it goes straight to the publisher, which polls.
      const hasDriveMedia = post.media.some((m) => !isLocalMediaId(m.driveFileId))
      if (!rs.committed) {
        if (account.status === 'disconnected' || account.deletedAt) throw new PauseSignal('account_disconnected')
        if (hasDriveMedia && !drive?.connected) throw new PauseSignal('drive_disconnected')
      }
      await this.tokens.getAccessToken(account.id) // ERR_TOKEN_EXPIRED when a refresh needs the user
      const tokenRow = await this.prisma.socialAccount.findUnique({ where: { id: account.id }, select: { tokenExpiresAt: true, providerMeta: true } })
      const creds: DriveCreds = { workspaceId: target.workspaceId, connectionId: drive?.id ?? '', accessToken: () => this.tokens.getDriveAccessToken(drive?.id ?? '') }
      const media = await this.resolveMedia(target.workspaceId, post.media, creds, rs.committed)
      const ctx = this.context({ job, run, rs, loaded, media, creds, signal: ac.signal, tokenExpiresAt: tokenRow?.tokenExpiresAt ?? null, providerMeta: tokenRow?.providerMeta ?? account.providerMeta })
      if (!rs.committed) {
        for (const m of media) {
          const incompatible = compatError(target.platform, m)
          if (incompatible) throw incompatible
        }
        await publisher.preflight(ctx)
      }
      await this.eventOnce(key, run, 'fetched', { files: media.length, note: 'streamed, not stored' })

      // 3. The one-upload-per-account semaphore, then the per-account start rate (live TikTok: 6 `init` per minute,
      //    counted only once this run holds the account). Both delay the job without burning an attempt (REVIEW
      //    W5-3); `finally` releases the lease when the rate window delays it.
      rs.lock = await this.locks.acquire(account.id)
      if (!rs.lock) {
        const busy = Number((job.data as PublishJobData & { busy?: number }).busy ?? 0)
        await job.updateData({ ...job.data, busy: busy + 1 } as PublishJobData)
        return await this.delay(job, token, busyDelay(busy))
      }
      const perMinute = (publisher as RateLimitedPublisher).accountRatePerMinute
      if (perMinute && !rs.committed) {
        const wait = await this.locks.rateWait(`${target.platform}:${account.id}`, perMinute)
        if (wait > 0) return await this.delay(job, token, wait)
      }
      await this.eventOnce(key, run, 'uploading', {})

      // 4–5. Stream + publish. The publisher calls ctx.commit() before the irreversible call and ctx.published() as
      //      soon as the platform returns its id; extras after that are best-effort.
      rs.phase = 'publish'
      const result = await publisher.publish(ctx)
      await ctx.published(result)
      this.forget(key)
      return 'published'
    } catch (e) {
      return await this.onError(e, { job, token, run, rs, key, loaded, signal: ac.signal })
    } finally {
      this.inflight.delete(ac)
      if (rs.lock && loaded) await this.locks.release(loaded.account.id, rs.lock).catch(() => undefined)
    }
  }

  /* ── Claim & load ─────────────────────────────────────────────────── */

  /**
   * Atomic claim (DESIGN §7.3, REVIEW F15): only the job of the current arm (`armSeq`) of a live post may move a
   * scheduled (current version, not paused) target to processing, or pick up its own processing attempt again
   * (BullMQ retry, recovery). Anything else is a stale job.
   */
  private async claim(d: PublishJobData) {
    const rows = await this.prisma.$queryRaw<{ id: string; attempt: number; committedAt: Date | null }[]>`
      UPDATE publish_targets t SET status = 'processing', progress = 0, "updatedAt" = now()
      FROM posts p
      WHERE p.id = t."postId" AND p."deletedAt" IS NULL AND t.id = ${d.targetId} AND t."armSeq" = ${d.armSeq}
        AND ((t.status = 'scheduled' AND t."scheduleVersion" = ${d.scheduleVersion} AND t."pausedReason" IS NULL)
          OR (t.status = 'processing' AND t.attempt = ${d.attempt}))
      RETURNING t.id, t.attempt, t."committedAt"`
    return rows[0] ?? null
  }

  private async load(targetId: string) {
    const target = await this.prisma.publishTarget.findUnique({
      where: { id: targetId },
      include: { post: { include: { media: { orderBy: { position: 'asc' } }, workspace: { select: { autoRetry: true } } } }, account: true },
    })
    if (!target) return null
    const drive = await this.prisma.driveConnection.findUnique({ where: { workspaceId: target.workspaceId } })
    return { target, account: target.account, drive }
  }

  /** Drive/local reference → what the platform receives. Live Drive metadata wins (a file trimmed in Drive then retried). */
  private async resolveMedia(workspaceId: string, rows: Loaded['target']['post']['media'], creds: DriveCreds, lenient: boolean): Promise<PublishMedia[]> {
    const out: PublishMedia[] = []
    for (const m of rows) {
      let item: DriveItem | null = null
      if (isLocalMediaId(m.driveFileId)) {
        item = await this.localMedia.get(workspaceId, m.driveFileId)
      } else {
        try {
          item = await this.drive.get(creds, m.driveFileId)
        } catch (e) {
          if (!lenient) {
            if (isDriveDisconnected(e)) throw new PauseSignal('drive_disconnected')
            if (isProviderError(e) && (e.code === 'ERR_FILE_MISSING' || e.code === 'ERR_REAUTH_REQUIRED')) throw new ProviderError('ERR_FILE_MISSING', false, { file: m.name })
            throw e
          }
        }
      }
      if ((!item || item.trashed) && !lenient) throw new ProviderError('ERR_FILE_MISSING', false, { file: m.name })
      const live = item && !item.trashed ? item : null
      out.push({
        driveFileId: m.driveFileId,
        name: m.name,
        kind: m.kind,
        sizeBytes: live?.sizeBytes !== undefined ? Number(live.sizeBytes) : Math.round(m.sizeMb * 1e6),
        durationSec: live?.durationSec ?? m.durationSec ?? undefined,
        width: live?.width ?? m.width ?? undefined,
        height: live?.height ?? m.height ?? undefined,
        mimeType: live?.mimeType || mimeFor(m.format, m.kind),
      })
    }
    return out
  }

  /* ── Publish context ──────────────────────────────────────────────── */

  private context(a: {
    job: Job<PublishJobData>
    run: PublishRun
    rs: RunState
    loaded: Loaded
    media: PublishMedia[]
    creds: DriveCreds
    signal: AbortSignal
    tokenExpiresAt: Date | null
    providerMeta: Prisma.JsonValue
  }): PipelineContext {
    const { run, rs, loaded, media, creds, signal } = a
    const { target, account } = loaded
    const post = target.post
    const settings = resolveSettings(target.settings, target.platform, media[0])
    const state: Record<string, unknown> = { ...asObject(target.providerState) }
    const throttle = new ProgressThrottle(Date.now())
    const owned = { id: run.targetId, status: 'processing' as const, attempt: run.attempt, armSeq: run.armSeq }
    const cancelled = () => new CancelledError(run.targetId)
    const checkCancelled = async () => {
      if (signal.aborted) throw signal.reason ?? cancelled()
      if (await this.scheduler.isCancelRequested(run.targetId, run.attempt)) throw cancelled()
    }

    return {
      target: { id: target.id, platform: target.platform, settings, caption: resolveCaption(target, settings, post), attempt: run.attempt },
      account: {
        id: account.id,
        externalId: account.externalId ?? '',
        name: account.name,
        accessToken: () => this.tokens.getAccessToken(account.id),
        meta: asObject(a.providerMeta),
        sandbox: SandboxScenarioService.accountFlags(a.providerMeta),
        tokenExpiresAt: a.tokenExpiresAt,
        profileUrl: account.profileUrl,
      },
      media,
      openMedia: async (i, range) => {
        const m = media[i]
        if (!m) throw new ProviderError('ERR_FILE_MISSING', false, { file: `#${i + 1}` })
        if (isLocalMediaId(m.driveFileId)) return (await this.localMedia.open(target.workspaceId, m.driveFileId, range)).stream
        return (await this.drive.open(creds, m.driveFileId, range)).stream
      },
      pullUrl: (i) => {
        const m = media[i]
        if (!m) throw new ProviderError('ERR_FILE_MISSING', false, { file: `#${i + 1}` })
        // Same token format and TTL as the Drive package's media proxy (DESIGN §6.6, REVIEW W3-2: 60 min).
        const token = signMediaToken(this.cfg.mediaProxySecret, { ws: target.workspaceId, fileId: m.driveFileId, targetId: target.id, exp: this.clock.nowMs() + MEDIA_TOKEN_TTL_MS })
        return this.cfg.publicUrl(`/api/media/${token}`)
      },
      state,
      saveState: async (patch) => {
        Object.assign(state, patch)
        await this.prisma.publishTarget.updateMany({ where: owned, data: { providerState: state as Prisma.InputJsonObject } })
      },
      onProgress: async (sent, total) => {
        if (signal.aborted) throw signal.reason ?? cancelled()
        const pct = throttle.next(sent, total, Date.now())
        if (pct === null) return
        await checkCancelled()
        const r = await this.prisma.publishTarget.updateMany({ where: owned, data: { progress: pct, bytesTransferred: BigInt(Math.max(0, Math.round(sent))) } })
        // Cancelled, deleted+restored or re-armed meanwhile: this run no longer owns the target.
        if (!r.count) throw cancelled()
        if (rs.lock) await this.locks.renew(account.id, rs.lock)
      },
      signal,
      workspaceId: target.workspaceId,
      postTitle: post.title,
      committedAt: target.committedAt,
      commit: async (providerState) => {
        if (providerState) Object.assign(state, providerState)
        const decision = await this.transitions.commitPoint(run, providerState)
        if (decision !== 'lost') rs.committed = true
        return decision
      },
      published: async (result) => {
        // Idempotent; a later call may add the permalink (markPublished then only updates the id/URL columns).
        const prev = rs.published
        if (prev && prev.externalPostId === result.externalPostId && (result.externalUrl === undefined || result.externalUrl === prev.externalUrl)) return
        await this.transitions.markPublished(run, { externalPostId: result.externalPostId, ...(result.externalUrl !== undefined ? { externalUrl: result.externalUrl } : {}) })
        rs.published = { ...prev, ...result }
      },
      warn: async (step, message) => {
        this.logger.warn(`Target ${run.targetId}: ${step} failed (${message})`)
        await this.prisma.targetEvent.create({ data: { targetId: run.targetId, type: 'warning', at: this.clock.now(), meta: { step, message: message.slice(0, 500) } } })
      },
      openFile: async (driveFileId, range) => {
        if (isLocalMediaId(driveFileId)) return (await this.localMedia.open(target.workspaceId, driveFileId, range)).stream
        return (await this.drive.open(creds, driveFileId, range)).stream
      },
      checkCancelled,
      now: () => this.clock.now(),
    }
  }

  /* ── Outcomes ─────────────────────────────────────────────────────── */

  private async onError(
    e: unknown,
    a: { job: Job<PublishJobData>; token: string | undefined; run: PublishRun; rs: RunState; key: string; loaded: Loaded | null; signal: AbortSignal },
  ): Promise<RunOutcome> {
    const { job, run, rs, key, loaded } = a
    if (e instanceof DelayedError) throw e
    if (e instanceof CancelledError) {
      this.forget(key)
      return 'cancelled'
    }
    if (a.signal.aborted && this.shuttingDown) {
      this.logger.log(`Target ${run.targetId}: upload interrupted by shutdown; recovery resumes it`)
      return 'interrupted'
    }
    if (e instanceof PauseSignal) return this.pause(run, e.reason, key)
    if (rs.published) {
      // The platform has the post and it is recorded; whatever failed afterwards must not fail the target.
      this.logger.warn(`Target ${run.targetId}: error after publishing ignored: ${asError(e).message}`)
      this.forget(key)
      return 'published'
    }
    if (isProviderError(e) && e.code === 'ERR_RATE_LIMITED') {
      const n = Number((job.data as PublishJobData & { rateLimited?: number }).rateLimited ?? 0)
      if (n < MAX_RATE_DELAYS) {
        await job.updateData({ ...job.data, rateLimited: n + 1 } as PublishJobData)
        return this.delay(job, a.token, Number(e.params.retryAfterMs) || RATE_DELAY_DEFAULT_MS)
      }
    }
    if (isProviderError(e) && e.code === 'ERR_TOKEN_EXPIRED' && loaded) {
      await this.tokens.markAccountReauth(loaded.account.id).catch((reauthError: unknown) =>
        this.logger.error(`Account ${loaded.account.id}: could not record re-authentication: ${asError(reauthError).message}`),
      )
    }
    const platform = loaded?.target.platform ?? (job.queueName.replace(/^publish-/, '') as Platform)
    let d = decideFailure(e, {
      platform,
      autoRetry: loaded?.target.post.workspace.autoRetry ?? true,
      attemptsMade: job.attemptsMade,
      maxAttempts: job.opts.attempts ?? 1,
      committed: rs.committed,
      phase: rs.phase,
      providerMode: this.cfg.providerMode,
    })
    const err = asError(e)
    if (d.action === 'retry') {
      this.logger.warn(`Target ${run.targetId}: ${err.message} — auto-retry (try ${job.attemptsMade + 1})`)
      await this.prisma.publishTarget
        .updateMany({ where: { id: run.targetId, status: 'processing', attempt: run.attempt, armSeq: run.armSeq }, data: { progress: 0, bytesTransferred: 0n, retried: true } })
        .catch(() => undefined)
      throw err
    }
    if (d.action === 'hold') {
      const holds = await this.countHold(run).catch(() => 0)
      if (holds < MAX_HOLDS) {
        this.logger.warn(`Target ${run.targetId}: outcome unknown after the commit point (${err.message}); the next run polls the platform`)
        throw err
      }
      // Still unconfirmed after many runs: stop looping and let a person decide (the post may already be live).
      d = unconfirmedFailure(platform, holds)
    }
    this.logger.log(`Target ${run.targetId}: failed ${d.code} (${err.message})`)
    await this.fail(run, d, loaded).catch((we: unknown) => this.logger.error(`Target ${run.targetId}: could not record the failure: ${asError(we).message}`))
    this.forget(key)
    throw new UnrecoverableError(d.error.message)
  }

  /** `failed` + JobError + event `rejected` + a `publish_failed` notification — only while this run owns the target. */
  private async fail(run: PublishRun, d: Extract<FailureDecision, { action: 'fail' }>, loaded: Loaded | null) {
    const now = this.clock.now()
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.publishTarget.updateMany({
        where: { id: run.targetId, status: 'processing', attempt: run.attempt, armSeq: run.armSeq, externalPostId: null },
        data: { status: 'failed', error: d.error as unknown as Prisma.InputJsonObject, progress: null, queueJobId: null, committedAt: null },
      })
      if (!r.count) return
      await tx.targetEvent.create({ data: { targetId: run.targetId, type: 'rejected', at: now, meta: { code: d.code, attempt: run.attempt } } })
      if (loaded)
        await tx.notification.create({
          data: {
            workspaceId: loaded.target.workspaceId,
            eventId: 'publish_failed',
            createdAt: now,
            payload: {
              targetId: run.targetId,
              postId: loaded.target.postId,
              title: loaded.target.post.title,
              platform: loaded.target.platform,
              accountId: loaded.account.id,
              code: d.code,
              message: d.error.message,
            },
          },
        })
    })
  }

  /** Account or Drive disconnected: back to `scheduled` with `pausedReason`; resume re-arms it (§7.5 step 2). */
  private async pause(run: PublishRun, reason: 'drive_disconnected' | 'account_disconnected', key: string): Promise<RunOutcome> {
    const now = this.clock.now()
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.publishTarget.updateMany({
        where: { id: run.targetId, status: 'processing', attempt: run.attempt, armSeq: run.armSeq },
        data: { status: 'scheduled', pausedReason: reason, progress: null, queueJobId: null },
      })
      if (r.count) await tx.targetEvent.create({ data: { targetId: run.targetId, type: 'paused', at: now, meta: { reason, by: 'worker' } } })
    })
    this.forget(key)
    return 'paused'
  }

  /** Counts runs that ended without knowing the outcome past the commit point (`providerState.holds`). */
  private async countHold(run: PublishRun): Promise<number> {
    const row = await this.prisma.publishTarget.findUnique({ where: { id: run.targetId }, select: { providerState: true } })
    const state = asObject(row?.providerState)
    const prev = asObject(state.holds)
    const n = (prev.attempt === run.attempt && typeof prev.n === 'number' ? prev.n : 0) + 1
    await this.prisma.publishTarget.updateMany({
      where: { id: run.targetId, status: 'processing', attempt: run.attempt, armSeq: run.armSeq },
      data: { providerState: { ...state, holds: { attempt: run.attempt, n } } as Prisma.InputJsonObject },
    })
    return n
  }

  /** Put the job back as delayed (not an attempt). BullMQ requires throwing `DelayedError` after `moveToDelayed`. */
  private async delay(job: Job, token: string | undefined, ms: number): Promise<never> {
    await job.moveToDelayed(Date.now() + ms, token)
    throw new DelayedError()
  }

  private async eventOnce(key: string, run: PublishRun, type: 'queued' | 'fetched' | 'uploading', meta: Record<string, unknown>) {
    let seen = this.written.get(key)
    if (seen?.has(type)) return
    if (!seen) {
      if (this.written.size > 10_000) this.written.clear()
      seen = new Set()
      this.written.set(key, seen)
    }
    seen.add(type)
    await this.prisma.targetEvent.create({ data: { targetId: run.targetId, type, at: this.clock.now(), meta: meta as Prisma.InputJsonObject } })
  }

  private forget(key: string) {
    this.written.delete(key)
  }
}
