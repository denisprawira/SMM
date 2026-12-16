import { randomBytes } from 'node:crypto'
import type { Platform } from '@smm/shared'
import { commentsSupported } from '@smm/shared/engagement'
import { ProviderError } from '../provider-errors.js'
import type { AccountCreds, CommentOwner, CommentsProvider, ProviderComment, ProviderDeps, ProviderReply } from '../provider.types.js'

/**
 * Sandbox comments (DESIGN §6.3): the seed holds the comment threads, so a sync returns nothing new and never changes
 * them; a reply "succeeds" immediately with a synthetic id, like the sandbox publishers.
 */
export class SandboxCommentsProvider implements CommentsProvider {
  readonly supported: boolean

  constructor(
    readonly platform: Platform,
    protected readonly deps: ProviderDeps,
  ) {
    this.supported = commentsSupported(platform)
  }

  async list(): Promise<ProviderComment[]> {
    return []
  }

  async reply(account: AccountCreds, a: { externalPostId: string; parentExternalId: string; text: string; owner: CommentOwner }): Promise<ProviderReply> {
    if (!this.supported) throw new ProviderError('ERR_PLATFORM_REJECTED', false, {}, 422, 'TikTok doesn’t let apps read or reply to comments')
    return {
      externalId: `sbx_reply_${randomBytes(6).toString('hex')}`,
      authorName: account.name,
      authorHandle: a.owner.handle.startsWith('@') ? a.owner.handle : null,
      authorAvatarUrl: null,
      authorIsOwner: true,
      text: a.text,
      likeCount: 0,
      publishedAt: this.deps.clock.now(),
    }
  }
}
