import { initialsOf, type Platform } from '@smm/shared'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, ProfileProvider, ProviderDeps, ProviderProfile } from '../../provider.types.js'
import { httpJson } from '../http.js'

const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels'

export type YouTubeChannel = {
  id: string
  snippet?: { title?: string; customUrl?: string }
  statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean }
  contentDetails?: { relatedPlaylists?: { uploads?: string } }
}

/** `channels.list` item → profile ('@handle' from `customUrl`; subscriber count null when hidden). */
export function youtubeProfileFromChannel(c: YouTubeChannel): ProviderProfile {
  const name = c.snippet?.title?.trim() || 'YouTube channel'
  const custom = c.snippet?.customUrl?.trim()
  const handle = custom ? (custom.startsWith('@') ? custom : `@${custom}`) : ''
  const subs = c.statistics?.hiddenSubscriberCount ? null : Number(c.statistics?.subscriberCount ?? Number.NaN)
  return {
    externalId: c.id,
    name,
    handle,
    initials: initialsOf(name) || 'YT',
    accountType: 'Channel',
    audienceCount: subs !== null && Number.isFinite(subs) ? subs : null,
    profileUrl: handle ? `https://www.youtube.com/${handle}` : `https://www.youtube.com/channel/${c.id}`,
    meta: { platform: 'youtube', uploadsPlaylistId: c.contentDetails?.relatedPlaylists?.uploads ?? null },
  }
}

/** `channels.list` with a bearer token: `mine=true` (after consent) or one channel id (refresh). */
export async function listChannels(accessToken: string, query: { mine: true } | { id: string }): Promise<YouTubeChannel[]> {
  const params = new URLSearchParams({ part: 'snippet,statistics,contentDetails', maxResults: '50', ...('mine' in query ? { mine: 'true' } : { id: query.id }) })
  const res = await httpJson<{ items?: YouTubeChannel[] }>(`${CHANNELS_URL}?${params}`, { headers: { Authorization: `Bearer ${accessToken}` }, retries: 1 })
  return res.items ?? []
}

/** YouTube channel details + subscriber count (DESIGN §6.4: `channels.list part=snippet,statistics,contentDetails`). */
export class YouTubeProfileProvider implements ProfileProvider {
  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {}

  async fetch(account: AccountCreds): Promise<ProviderProfile> {
    const token = await account.accessToken()
    const [channel] = account.externalId ? await listChannels(token, { id: account.externalId }) : await listChannels(token, { mine: true })
    if (!channel) throw new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 404, 'The YouTube channel is no longer available to this Google account')
    return youtubeProfileFromChannel(channel)
  }
}
