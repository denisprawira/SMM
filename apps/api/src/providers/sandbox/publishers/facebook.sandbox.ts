import type { SandboxScenario } from '@smm/shared'
import type { PipelineContext } from '../../../modules/publishing/pipeline/publisher-kit.js'
import { ProviderError } from '../../provider-errors.js'
import { SandboxPublisher } from './sandbox-publisher.js'

/**
 * Sandbox Facebook Pages (DESIGN §6.3): the account flag `permissionRevoked` (acc_fb_studio in the seed) →
 * ERR_PERMISSION_REVOKED `{page}` before streaming. Reconnecting the account clears the flag; a retry then succeeds.
 */
export class SandboxFacebookPublisher extends SandboxPublisher {
  readonly platform = 'facebook' as const

  protected check(ctx: PipelineContext, _scenario: SandboxScenario): void {
    if (ctx.account.sandbox.permissionRevoked) throw new ProviderError('ERR_PERMISSION_REVOKED', false, { page: ctx.account.name })
    if (this.tokenExpired(ctx)) throw this.expiredError(ctx)
  }
}
