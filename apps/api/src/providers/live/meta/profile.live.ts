import { initialsOf, type Platform } from '@smm/shared'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, ProfileProvider, ProviderDeps, ProviderProfile } from '../../provider.types.js'
import { httpJson } from '../http.js'

export const graphBase = (deps: ProviderDeps) => `https://graph.facebook.com/${deps.cfg.env.META_GRAPH_VERSION}`

export type MetaPage = {
  id: string
  name?: string
  access_token?: string
  link?: string
  username?: string
  followers_count?: number
  fan_count?: number
  instagram_business_account?: MetaIgUser
}
export type MetaIgUser = { id: string; username?: string; name?: string; followers_count?: number }

export const PAGE_FIELDS = 'id,name,link,username,followers_count,fan_count'
export const IG_FIELDS = 'id,username,name,followers_count'

/**
 * Graph errors come back as HTTP 400 with `{ error: { code, error_subcode } }`. Invalid / expired tokens (190) and
 * revoked permissions (10, 200–299) need the user to log in again.
 */
export function metaReauthOn(e: unknown): never {
  if (e instanceof ProviderError && e.code !== 'ERR_REAUTH_REQUIRED') {
    const m = /"code"\s*:\s*(\d+)/.exec(e.message)
    const code = m ? Number(m[1]) : NaN
    if (code === 190 || code === 102 || code === 10 || (code >= 200 && code < 300)) {
      throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, e.providerStatus ?? 400, 'Meta needs the user to log in again')
    }
  }
  throw e
}

export function facebookProfileFromPage(p: MetaPage, metaUserId: string | null): ProviderProfile {
  const name = p.name?.trim() || 'Facebook Page'
  return {
    externalId: p.id,
    name,
    handle: `facebook.com/${p.username ?? p.id}`,
    initials: initialsOf(name) || 'FB',
    accountType: 'Page',
    audienceCount: p.followers_count ?? p.fan_count ?? null,
    profileUrl: p.link ?? `https://www.facebook.com/${p.username ?? p.id}`,
    meta: { platform: 'facebook', pageId: p.id, metaUserId },
  }
}

export function instagramProfileFromUser(ig: MetaIgUser, pageId: string | null, metaUserId: string | null): ProviderProfile {
  const name = ig.name?.trim() || ig.username || 'Instagram account'
  return {
    externalId: ig.id,
    name,
    handle: ig.username ? `@${ig.username}` : '',
    initials: initialsOf(name) || 'IG',
    accountType: 'Business',
    audienceCount: ig.followers_count ?? null,
    profileUrl: ig.username ? `https://www.instagram.com/${ig.username}/` : '',
    meta: { platform: 'instagram', igUserId: ig.id, pageId, metaUserId },
  }
}

/** Instagram professional account / Facebook Page details through the Graph API (DESIGN §6.4). */
export class MetaProfileProvider implements ProfileProvider {
  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {}

  async fetch(account: AccountCreds): Promise<ProviderProfile> {
    if (!account.externalId) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 404, 'The account has no platform id yet')
    const token = await account.accessToken()
    const fields = this.platform === 'instagram' ? IG_FIELDS : PAGE_FIELDS
    const params = new URLSearchParams({ fields, access_token: token })
    const metaUserId = typeof account.meta.metaUserId === 'string' ? account.meta.metaUserId : null
    const pageId = typeof account.meta.pageId === 'string' ? account.meta.pageId : null
    if (this.platform === 'instagram') {
      const ig = await httpJson<MetaIgUser>(`${graphBase(this.deps)}/${account.externalId}?${params}`, { retries: 1 }).catch(metaReauthOn)
      return instagramProfileFromUser(ig, pageId, metaUserId)
    }
    const page = await httpJson<MetaPage>(`${graphBase(this.deps)}/${account.externalId}?${params}`, { retries: 1 }).catch(metaReauthOn)
    return facebookProfileFromPage(page, metaUserId)
  }
}
