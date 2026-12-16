import type { ProviderProfile } from '../../provider.types.js'
import { GoogleOAuthBase } from '../google/oauth.live.js'
import { listChannels, youtubeProfileFromChannel } from './profile.live.js'

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
]

/**
 * YouTube (DESIGN §6.4): the shared Google OAuth flow with upload, playlist-write, readonly and analytics scopes. Brand channels are
 * picked on Google's account chooser; the exchange returns the channel(s) of the chosen identity.
 */
export class YouTubeOAuthProvider extends GoogleOAuthBase {
  readonly id = 'youtube' as const
  protected readonly scopes = YOUTUBE_SCOPES

  protected async profilesFor(accessToken: string): Promise<ProviderProfile[]> {
    return (await listChannels(accessToken, { mine: true })).map(youtubeProfileFromChannel)
  }
}
