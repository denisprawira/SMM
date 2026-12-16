import { formatDuration, type Platform, type SandboxScenario } from '@smm/shared'
import { CommitLostError, countedChunks, drain, pipelineContext, totalBytes, type PipelineContext } from '../../../modules/publishing/pipeline/publisher-kit.js'
import { ProviderError } from '../../provider-errors.js'
import type { ProviderDeps, PublishContext, PublisherProvider, PublishResult } from '../../provider.types.js'
import { SandboxScenarioService } from '../scenario.js'

/**
 * Deterministic sandbox publisher (DESIGN §6.3). Platform rules are checked in `preflight()` so a doomed retry
 * fails before anything is streamed (REVIEW W5-4: Calendar's `wait=true` retry sees the result within seconds).
 * `publish()` streams every Drive byte through a counting sink at the workspace's `uploadMbps` (progress shows up as
 * `Uploading · 64%`), commits, and returns `sbx_<targetId>` with the account's profile URL. A resumed run (past the
 * commit point) "polls" the sandbox platform, which already has the post.
 */
export abstract class SandboxPublisher implements PublisherProvider {
  abstract readonly platform: Platform

  constructor(protected readonly deps: ProviderDeps) {}

  /** Platform-specific rules; throw `ProviderError` (non-retryable) to reject. */
  protected abstract check(ctx: PipelineContext, scenario: SandboxScenario): void

  async preflight(raw: PublishContext): Promise<void> {
    const ctx = pipelineContext(raw)
    this.check(ctx, await this.scenario(ctx))
  }

  async publish(raw: PublishContext): Promise<PublishResult> {
    const ctx = pipelineContext(raw)
    const result: PublishResult = { externalPostId: `sbx_${ctx.target.id}`, ...(ctx.account.profileUrl ? { externalUrl: ctx.account.profileUrl } : {}) }
    if (ctx.committedAt) return result

    const scenario = await this.scenario(ctx)
    const total = totalBytes(ctx)
    const bytesPerSec = (scenario.uploadMbps * 1_000_000) / 8
    const startedAt = Date.now()
    let base = 0
    for (let i = 0; i < ctx.media.length; i++) {
      base += await drain(countedChunks(await ctx.openMedia(i), ctx, { base, total, bytesPerSec, startedAt }))
    }
    await ctx.onProgress(total, total)

    const decision = await ctx.commit({ sandboxPostId: result.externalPostId })
    if (decision === 'lost') throw new CommitLostError(ctx.target.id)
    await ctx.published(result)
    return result
  }

  protected async scenario(ctx: PipelineContext): Promise<SandboxScenario> {
    if (ctx.workspaceId) return this.deps.scenario.get(ctx.workspaceId)
    const t = await this.deps.prisma.publishTarget.findUnique({ where: { id: ctx.target.id }, select: { workspace: { select: { sandbox: true } } } })
    return SandboxScenarioService.parse(t?.workspace.sandbox)
  }

  /** The account's access expired (and the worker's refresh did not renew it). */
  protected tokenExpired(ctx: PipelineContext) {
    return !!ctx.account.tokenExpiresAt && ctx.account.tokenExpiresAt.getTime() < ctx.now().getTime()
  }

  protected expiredError(ctx: PipelineContext) {
    return new ProviderError('ERR_TOKEN_EXPIRED', false, { account: ctx.account.name })
  }

  /** Longest video of the post, if any exceeds `limitSec`. */
  protected tooLong(ctx: PipelineContext, limitSec: number) {
    return ctx.media.find((m) => m.kind === 'video' && (m.durationSec ?? 0) > limitSec)
  }

  protected durationError(sec: number, limitMin: number) {
    return new ProviderError('ERR_DURATION_LIMIT', false, { duration: formatDuration(sec), limitMin })
  }
}
