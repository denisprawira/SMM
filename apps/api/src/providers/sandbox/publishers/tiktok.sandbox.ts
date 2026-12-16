import { PLATFORM_LIMITS, type SandboxScenario } from '@smm/shared'
import type { PipelineContext } from '../../../modules/publishing/pipeline/publisher-kit.js'
import { SandboxPublisher } from './sandbox-publisher.js'

/**
 * Sandbox TikTok (DESIGN §6.3): videos over 10 min → ERR_DURATION_LIMIT `{duration}` (retrying `job_8f21c4`, an 11:02
 * file, fails again); images → photo post; an expired token → ERR_TOKEN_EXPIRED.
 */
export class SandboxTikTokPublisher extends SandboxPublisher {
  readonly platform = 'tiktok' as const

  protected check(ctx: PipelineContext, _scenario: SandboxScenario): void {
    if (this.tokenExpired(ctx)) throw this.expiredError(ctx)
    const long = this.tooLong(ctx, PLATFORM_LIMITS.tiktokMaxSec)
    if (long) throw this.durationError(long.durationSec ?? 0, PLATFORM_LIMITS.tiktokMaxSec / 60)
  }
}
