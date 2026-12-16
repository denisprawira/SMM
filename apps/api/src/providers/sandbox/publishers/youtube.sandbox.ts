import type { SandboxScenario } from '@smm/shared'
import type { PipelineContext } from '../../../modules/publishing/pipeline/publisher-kit.js'
import { ProviderError } from '../../provider-errors.js'
import { SandboxPublisher } from './sandbox-publisher.js'

/**
 * Sandbox YouTube (DESIGN §6.3): while the clock is before the scenario's `youtubeQuotaExhaustedUntil` (seed
 * 2025-11-22T08:00Z = the next 12:00 AM PT) uploads fail ERR_QUOTA_EXCEEDED (remedy wait), so retrying `job_7d1049`
 * fails until the clock passes it. Images → ERR_UNSUPPORTED_MEDIA.
 */
export class SandboxYouTubePublisher extends SandboxPublisher {
  readonly platform = 'youtube' as const

  protected check(ctx: PipelineContext, scenario: SandboxScenario): void {
    const image = ctx.media.find((m) => m.kind === 'image')
    if (image) throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: image.name })
    const until = scenario.youtubeQuotaExhaustedUntil ? Date.parse(scenario.youtubeQuotaExhaustedUntil) : NaN
    if (Number.isFinite(until) && ctx.now().getTime() < until) throw new ProviderError('ERR_QUOTA_EXCEEDED', false)
    if (this.tokenExpired(ctx)) throw this.expiredError(ctx)
  }
}
