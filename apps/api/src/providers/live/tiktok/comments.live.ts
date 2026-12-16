import { ProviderError } from '../../provider-errors.js'
import type { CommentsProvider, ProviderComment, ProviderReply } from '../../provider.types.js'

/**
 * TikTok's Display API (Login Kit, the API Relay is approved for) reports only `comment_count` per video; reading and
 * replying to comments needs TikTok's separate Business API. The Engagement page shows TikTok posts with their
 * counts and links to the post instead.
 */
export class TikTokCommentsProvider implements CommentsProvider {
  readonly supported = false

  async list(): Promise<ProviderComment[]> {
    return []
  }

  async reply(): Promise<ProviderReply> {
    throw new ProviderError('ERR_PLATFORM_REJECTED', false, {}, 422, 'TikTok doesn’t let apps read or reply to comments')
  }
}
