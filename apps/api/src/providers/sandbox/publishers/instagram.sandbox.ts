import { PLATFORM_LIMITS, type SandboxScenario } from '@smm/shared'
import type { PipelineContext } from '../../../modules/publishing/pipeline/publisher-kit.js'
import { SandboxPublisher } from './sandbox-publisher.js'

/**
 * Sandbox Instagram (DESIGN §6.3): Reels over 15 min → ERR_DURATION_LIMIT; `tokenExpiresAt < now` → ERR_TOKEN_EXPIRED
 * (`acc_ig_shop`, which expires in 2 days, publishes fine).
 */
export class SandboxInstagramPublisher extends SandboxPublisher {
  readonly platform = 'instagram' as const

  protected check(ctx: PipelineContext, _scenario: SandboxScenario): void {
    if (this.tokenExpired(ctx)) throw this.expiredError(ctx)
    const long = this.tooLong(ctx, PLATFORM_LIMITS.reelsMaxSec)
    if (long) throw this.durationError(long.durationSec ?? 0, PLATFORM_LIMITS.reelsMaxSec / 60)
  }
}
