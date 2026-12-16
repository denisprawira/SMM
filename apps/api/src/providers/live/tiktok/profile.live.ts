import { initialsOf, type Platform } from '@smm/shared'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, ProfileProvider, ProviderDeps, ProviderProfile } from '../../provider.types.js'
import { httpJson } from '../http.js'

export const TIKTOK_API = 'https://open.tiktokapis.com'
const USER_FIELDS = 'open_id,union_id,avatar_url,display_name,username,follower_count,profile_deep_link'

export type TikTokUser = { open_id: string; union_id?: string; display_name?: string; username?: string; follower_count?: number; profile_deep_link?: string }
type TikTokEnvelope<T> = { data?: T; error?: { code?: string; message?: string; log_id?: string } }

/** `GET /v2/user/info/` user → profile. TikTok's API does not expose Business vs Creator, so new accounts are Creator. */
export function tiktokProfileFromUser(u: TikTokUser): ProviderProfile {
  const name = u.display_name?.trim() || u.username || 'TikTok account'
  const handle = u.username ? `@${u.username}` : ''
  return {
    externalId: u.open_id,
    name,
    handle,
    initials: initialsOf(name) || 'TT',
    accountType: 'Creator',
    audienceCount: typeof u.follower_count === 'number' ? u.follower_count : null,
    profileUrl: handle ? `https://www.tiktok.com/${handle}` : (u.profile_deep_link ?? ''),
    meta: { platform: 'tiktok', unionId: u.union_id ?? null },
  }
}

/** Display name, @username and follower count of the token's user. */
export async function fetchTikTokUser(accessToken: string): Promise<TikTokUser> {
  const res = await httpJson<TikTokEnvelope<{ user?: TikTokUser }>>(`${TIKTOK_API}/v2/user/info/?fields=${USER_FIELDS}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    retries: 1,
  })
  const code = res.error?.code
  if (code && code !== 'ok') {
    if (/access_token|scope_not_authorized|invalid/i.test(code)) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 401, res.error?.message || code)
    throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, res.error?.message || code)
  }
  if (!res.data?.user?.open_id) throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: 'TikTok returned no user' })
  return res.data.user
}

/** TikTok Login Kit v2 profile (DESIGN §6.4). */
export class TikTokProfileProvider implements ProfileProvider {
  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {}

  async fetch(account: AccountCreds): Promise<ProviderProfile> {
    return tiktokProfileFromUser(await fetchTikTokUser(await account.accessToken()))
  }
}
