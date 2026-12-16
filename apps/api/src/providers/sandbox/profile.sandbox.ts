import type { Platform } from '@smm/shared'
import { ProviderError } from '../provider-errors.js'
import type { AccountCreds, AccountType, ProfileProvider, ProviderDeps, ProviderProfile } from '../provider.types.js'

/**
 * Sandbox profiles (DESIGN §6.3): the "platform" reports the stored identity and audience unchanged, so a refresh
 * only moves `lastSyncedAt`. It still asks for an access token first, so an expiring token goes through the same
 * refresh / reauth path as live.
 */
export class SandboxProfileProvider implements ProfileProvider {
  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {}

  async fetch(account: AccountCreds): Promise<ProviderProfile> {
    await account.accessToken()
    const row = await this.deps.prisma.socialAccount.findUnique({ where: { id: account.id } })
    if (!row || row.deletedAt) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 401, 'The account no longer exists on the platform')
    return {
      externalId: row.externalId ?? `sbx_${row.id}`,
      name: row.name,
      handle: row.handle,
      initials: row.initials,
      accountType: row.accountType as AccountType,
      audienceCount: row.audienceCount,
      profileUrl: row.profileUrl ?? '',
    }
  }
}
