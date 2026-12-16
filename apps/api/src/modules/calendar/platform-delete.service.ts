import { Inject, Injectable, Logger } from '@nestjs/common'
import { PLATFORM_LABEL, type Platform } from '@smm/shared'
import type { DeleteEverywhereResult } from '@smm/shared/calendar'
import type { RequestContext } from '../../common/request-context.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { isProviderError } from '../../providers/provider-errors.js'
import { PUBLISHERS, type AccountCreds, type PublisherProvider } from '../../providers/provider.types.js'
import { SandboxScenarioService } from '../../providers/sandbox/scenario.js'
import { TokenService } from '../../providers/token.service.js'
import { asObject } from '../accounts/accounts.service.js'
import { toCalendarPost, type TargetWithAccount } from '../publishing/core/target-dto.js'
import { assertPostAccess, TargetTransitionsService } from '../publishing/core/target-transitions.service.js'

/**
 * "Delete everywhere": deletes a post's live copies on each platform whose API allows it (Instagram, Facebook,
 * YouTube; TikTok has no delete API → `manual`), then soft-deletes the post. If any platform fails, the post stays
 * so the user can try again — copies already deleted count as deleted on the next try. Each deleted copy leaves the
 * Engagement page and analytics at once (`content_insights.removedAt`), without waiting for the next sync.
 */
@Injectable()
export class PlatformDeleteService {
  private readonly logger = new Logger(PlatformDeleteService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly transitions: TargetTransitionsService,
    private readonly tokens: TokenService,
    @Inject(PUBLISHERS) private readonly publishers: Record<Platform, PublisherProvider>,
  ) {}

  async deleteEverywhere(ctx: RequestContext, postId: string): Promise<DeleteEverywhereResult> {
    const post = await this.transitions.loadPost(ctx, postId)
    assertPostAccess(ctx, post)
    const removed: Platform[] = []
    const manual: Platform[] = []
    const failed: DeleteEverywhereResult['failed'] = []
    for (const t of post.targets) {
      if (!t.externalPostId) continue
      const platform = t.platform as Platform
      const publisher = this.publishers[platform]
      if (!publisher.deletePost) {
        manual.push(platform)
        continue
      }
      try {
        await publisher.deletePost(this.creds(t), t.externalPostId)
        removed.push(platform)
        await this.prisma.contentInsight.updateMany({ where: { workspaceId: ctx.workspaceId, platform, externalPostId: t.externalPostId, removedAt: null }, data: { removedAt: this.clock.now() } })
      } catch (e) {
        this.logger.warn(`Delete on ${platform} failed for target ${t.id}: ${(e as Error).message}`)
        failed.push({ platform, message: failureMessage(platform, e) })
      }
    }
    if (failed.length) return { deleted: false, post: toCalendarPost(post), removed, manual, failed }
    return { deleted: true, post: await this.transitions.deletePost(ctx, postId), removed, manual, failed }
  }

  private creds(t: TargetWithAccount): AccountCreds {
    const a = t.account
    return {
      id: a.id,
      workspaceId: a.workspaceId,
      platform: a.platform as Platform,
      externalId: a.externalId,
      name: a.name,
      accessToken: () => this.tokens.getAccessToken(a.id),
      meta: asObject(a.providerMeta),
      sandbox: SandboxScenarioService.accountFlags(a.providerMeta),
    }
  }
}

function failureMessage(platform: Platform, e: unknown): string {
  const label = PLATFORM_LABEL[platform]
  if (isProviderError(e)) {
    if (e.code === 'ERR_PERMISSION_REVOKED' || e.code === 'ERR_TOKEN_EXPIRED') return `Reconnect ${label} on the Accounts page and allow Relay to delete posts.`
    if (typeof e.params.reason === 'string') return e.params.reason
  }
  return `${label} didn’t delete the post. Try again in a minute.`
}
