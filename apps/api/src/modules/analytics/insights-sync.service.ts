import { Inject, Injectable, Logger } from '@nestjs/common'
import { addDaysIso, dateInZone, PLATFORM_LABEL, THUMBNAIL_TONES, zonedInstant, type Platform, type ThumbnailTone } from '@smm/shared'
import { ANALYTICS_HISTORY_DAYS, ANALYTICS_PLATFORMS } from '@smm/shared/analytics'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { isProviderError } from '../../providers/provider-errors.js'
import { INSIGHTS_PROVIDERS, type AccountCreds, type InsightsProvider } from '../../providers/provider.types.js'
import { SandboxScenarioService } from '../../providers/sandbox/scenario.js'
import { TokenService } from '../../providers/token.service.js'
import { mergeDaily, type RichInsightsBatch } from './insights-batch.js'

export type PlatformSyncOutcome = { ok: true } | { ok: false; code: number; message: string }

type Account = { id: string; workspaceId: string; platform: Platform; externalId: string | null; name: string; handle: string; providerMeta: unknown }

const isoOf = (d: Date) => d.toISOString().slice(0, 10)
const utcDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
/** A platform preview link, kept only when it is a well-formed https URL (it is rendered as an <img> src). */
const httpsUrl = (u: string | undefined): string | null => {
  if (!u) return null
  try {
    return new URL(u).protocol === 'https:' ? u : null
  } catch {
    return null
  }
}
const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** Stable placeholder tone for a platform post that was not published through Relay. */
function toneFor(key: string): ThumbnailTone {
  let h = 0
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) | 0
  return THUMBNAIL_TONES[Math.abs(h) % THUMBNAIL_TONES.length]!
}

/**
 * Pulls platform insights into `metric_daily` / `content_insights` and records per-platform sync health in
 * `provider_sync_states` (DESIGN §5.3 #11–#12, §7.8). Used synchronously by the refresh endpoints and by the
 * scheduled `insights-sync` job.
 *
 * Only `connected` accounts are synced (REVIEW W4-3). A platform is `error` only when a connected account fails with
 * a provider error; an account whose token can no longer be refreshed flips to `reauth` without failing the platform.
 */
@Injectable()
export class InsightsSyncService {
  private readonly logger = new Logger(InsightsSyncService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly tokens: TokenService,
    @Inject(INSIGHTS_PROVIDERS) private readonly providers: Record<Platform, InsightsProvider>,
  ) {}

  /** #11: every platform in analytics order; `analyticsRefreshedAt = now` whatever the outcome. */
  async refreshAll(workspaceId: string): Promise<{ failed: Platform[] }> {
    const failed: Platform[] = []
    for (const platform of ANALYTICS_PLATFORMS) {
      const outcome = await this.syncPlatform(workspaceId, platform)
      if (!outcome.ok) failed.push(platform)
    }
    await this.prisma.workspace.update({ where: { id: workspaceId }, data: { analyticsRefreshedAt: this.clock.now() } })
    return { failed }
  }

  /** #12 and each step of #11: sync every connected account of one platform, then record the platform's state. */
  async syncPlatform(workspaceId: string, platform: Platform): Promise<PlatformSyncOutcome> {
    const startedAt = this.clock.now()
    const accounts: Account[] = await this.prisma.socialAccount.findMany({
      where: { workspaceId, platform, status: 'connected', deletedAt: null },
      orderBy: { position: 'asc' },
      select: { id: true, workspaceId: true, platform: true, externalId: true, name: true, handle: true, providerMeta: true },
    })
    let failure: { code: number; message: string } | null = null
    for (const account of accounts) {
      try {
        const since = await this.sinceFor(workspaceId, account.id)
        const batch = (await this.providers[platform].sync(this.creds(account), since)) as RichInsightsBatch
        await this.store(workspaceId, account, batch)
      } catch (e) {
        if (isProviderError(e) && (e.code === 'ERR_REAUTH_REQUIRED' || e.code === 'ERR_TOKEN_EXPIRED')) {
          await this.prisma.socialAccount.updateMany({ where: { id: account.id, status: 'connected' }, data: { status: 'reauth' } })
          this.logger.warn(`Insights sync: ${account.id} needs re-authentication (account flipped to reauth)`)
          continue
        }
        const code = isProviderError(e) ? (e.providerStatus ?? (e.code === 'ERR_RATE_LIMITED' ? 429 : 503)) : 500
        const message = e instanceof Error ? e.message : String(e)
        this.logger.warn(`Insights sync failed for ${account.id} (${platform}): ${code} ${message}`)
        failure ??= { code, message }
      }
    }
    await this.writeState(workspaceId, platform, failure, startedAt)
    return failure ? { ok: false, ...failure } : { ok: true }
  }

  /** Scheduled job: every workspace with at least one connected account. */
  async syncAll(): Promise<void> {
    const workspaces = await this.prisma.workspace.findMany({ where: { accounts: { some: { status: 'connected', deletedAt: null } } }, select: { id: true } })
    for (const ws of workspaces) {
      try {
        await this.refreshAll(ws.id)
      } catch (e) {
        this.logger.error(`Insights sync of workspace ${ws.id} failed: ${(e as Error).message}`)
      }
    }
  }

  private async writeState(workspaceId: string, platform: Platform, failure: { code: number } | null, now: Date) {
    const key = { workspaceId_platform: { workspaceId, platform } }
    if (!failure) {
      await this.prisma.providerSyncState.upsert({ where: key, create: { workspaceId, platform, status: 'ok', lastSyncAt: now, code: null }, update: { status: 'ok', lastSyncAt: now, code: null } })
      return
    }
    // `lastSyncAt` is the last SUCCESSFUL sync: a failure keeps it ("Last successful sync: 14 min ago").
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { analyticsRefreshedAt: true } })
    await this.prisma.providerSyncState.upsert({
      where: key,
      create: { workspaceId, platform, status: 'error', lastSyncAt: ws?.analyticsRefreshedAt ?? now, code: failure.code },
      update: { status: 'error', code: failure.code },
    })
  }

  /** Re-read the last 3 days (platforms revise recent numbers); a first sync backfills the whole history. */
  private async sinceFor(workspaceId: string, accountId: string): Promise<string> {
    const [agg, ws] = await Promise.all([
      this.prisma.metricDaily.aggregate({ where: { accountId }, _max: { date: true } }),
      this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timeZone: true } }),
    ])
    if (agg._max.date) return addDaysIso(isoOf(agg._max.date), -3)
    return addDaysIso(this.clock.today(ws?.timeZone ?? 'UTC'), -(ANALYTICS_HISTORY_DAYS - 1))
  }

  private creds(a: Account): AccountCreds {
    return {
      id: a.id,
      workspaceId: a.workspaceId,
      platform: a.platform,
      externalId: a.externalId,
      name: a.name,
      accessToken: () => this.tokens.getAccessToken(a.id),
      meta: asObject(a.providerMeta),
      sandbox: SandboxScenarioService.accountFlags(a.providerMeta),
    }
  }

  /** Upsert one account's batch. Published/failed per day come from Relay's own targets (REVIEW W4-1). */
  private async store(workspaceId: string, account: Account, batch: RichInsightsBatch) {
    const daily = mergeDaily(batch.daily.filter((d) => d.accountId === account.id))
    const posts = batch.posts.filter((p) => p.accountId === account.id)
    if (batch.coveredFrom) await this.markRemoved(workspaceId, account, batch.listed ?? posts.map((p) => p.externalPostId), batch.coveredFrom)
    if (!daily.length && !posts.length) return

    if (daily.length) {
      const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timeZone: true } })
      const tz = ws?.timeZone ?? 'UTC'
      const range = { gte: zonedInstant(daily[0]!.date, 0, tz), lt: zonedInstant(addDaysIso(daily.at(-1)!.date, 1), 0, tz) }
      const [published, failed] = await Promise.all([
        this.prisma.publishTarget.findMany({ where: { workspaceId, accountId: account.id, status: 'published', publishedAt: range }, select: { publishedAt: true } }),
        this.prisma.publishTarget.findMany({ where: { workspaceId, accountId: account.id, status: 'failed', scheduledAt: range }, select: { scheduledAt: true } }),
      ])
      const count = (dates: (Date | null)[]) => {
        const m = new Map<string, number>()
        for (const d of dates) if (d) m.set(dateInZone(d, tz), (m.get(dateInZone(d, tz)) ?? 0) + 1)
        return m
      }
      const publishedOn = count(published.map((t) => t.publishedAt))
      const failedOn = count(failed.map((t) => t.scheduledAt))
      for (const d of daily) {
        const values = {
          views: d.views,
          engagements: d.engagements,
          published: publishedOn.get(d.date) ?? 0,
          failed: failedOn.get(d.date) ?? 0,
          likes: d.likes ?? null,
          comments: d.comments ?? null,
          shares: d.shares ?? null,
          saves: d.saves ?? null,
          reach: d.reach ?? null,
        }
        await this.prisma.metricDaily.upsert({
          where: { accountId_date: { accountId: account.id, date: utcDate(d.date) } },
          create: { accountId: account.id, date: utcDate(d.date), workspaceId, platform: account.platform, ...values },
          update: values,
        })
      }
    }

    // One content row per platform post; rows of the same Relay post merge at read time (REVIEW W4-2).
    for (const p of posts) {
      const relay = await this.prisma.publishTarget.findFirst({
        where: { workspaceId, accountId: account.id, externalPostId: p.externalPostId },
        select: { post: { select: { id: true, title: true, tone: true } } },
      })
      const views = Math.max(0, Math.round(p.views))
      const engaged = p.likes + p.comments + (p.shares ?? 0) + (p.saves ?? 0)
      const values = {
        postId: relay?.post.id ?? null,
        title: relay?.post.title ?? p.title?.trim() ?? `${PLATFORM_LABEL[account.platform]} post`,
        tone: relay?.post.tone ?? toneFor(`${account.platform}:${p.externalPostId}`),
        publishedOn: utcDate(p.publishedOn),
        views,
        engRate: views ? Math.round((engaged / views) * 1000) / 10 : 0,
        likes: Math.round(p.likes),
        comments: Math.round(p.comments),
        shares: p.shares === null ? null : Math.round(p.shares),
        thumbnailUrl: httpsUrl(p.thumbnailUrl),
        removedAt: null,
      }
      const target = { position: 0, platform: account.platform, accountId: account.id, weight: 1 }
      const existing = await this.prisma.contentInsight.findFirst({ where: { workspaceId, platform: account.platform, externalPostId: p.externalPostId }, select: { id: true } })
      if (existing) {
        await this.prisma.$transaction([
          this.prisma.contentInsight.update({ where: { id: existing.id }, data: values }),
          this.prisma.contentInsightTarget.deleteMany({ where: { contentId: existing.id } }),
          this.prisma.contentInsightTarget.create({ data: { contentId: existing.id, ...target } }),
        ])
      } else {
        await this.prisma.contentInsight.create({ data: { workspaceId, platform: account.platform, externalPostId: p.externalPostId, ...values, targets: { create: target } } })
      }
    }
  }

  /**
   * Posts of the account the platform no longer lists (deleted, or hidden like an archived Instagram post) leave the
   * Engagement page, analytics and overview: `removedAt` is set, comments are kept, and a post listed again comes back.
   */
  private async markRemoved(workspaceId: string, account: Account, listed: string[], coveredFrom: string) {
    const { count } = await this.prisma.contentInsight.updateMany({
      where: {
        workspaceId,
        platform: account.platform,
        removedAt: null,
        externalPostId: { not: null, notIn: listed },
        publishedOn: { gte: utcDate(coveredFrom) },
        targets: { some: { accountId: account.id } },
      },
      data: { removedAt: this.clock.now() },
    })
    if (count) this.logger.log(`Insights sync: ${count} post(s) of ${account.id} (${account.platform}) no longer on the platform, hidden`)
  }
}
