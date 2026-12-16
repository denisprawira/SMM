import type { Platform } from '@smm/shared'
import { ProviderError } from '../provider-errors.js'
import type { AccountCreds, InsightsBatch, InsightsProvider, ProviderDeps } from '../provider.types.js'

/**
 * Sandbox insights (DESIGN §6.3): no new data, so every analytics figure stays byte-identical across refreshes.
 * The workspace scenario `youtubeInsightsOutage` makes the next YouTube sync fail with a 503 (the "Couldn’t load
 * YouTube analytics" demo) and is cleared by that failure, so "Try again" then succeeds.
 */
export class SandboxInsightsProvider implements InsightsProvider {
  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {}

  async sync(account: AccountCreds, _since: string): Promise<InsightsBatch> {
    if (this.platform === 'youtube') {
      const scenario = await this.deps.scenario.get(account.workspaceId)
      if (scenario.youtubeInsightsOutage) {
        await this.deps.scenario.patch(account.workspaceId, { youtubeInsightsOutage: false })
        throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, 503, 'YouTube Analytics API returned 503 Service Unavailable')
      }
    }
    return { daily: [], posts: [] }
  }
}
