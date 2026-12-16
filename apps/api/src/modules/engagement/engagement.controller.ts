import { Controller, Get, HttpCode, Post } from '@nestjs/common'
import {
  CommentReplySchema,
  CommentsPageSchema,
  CommentsQuerySchema,
  EngagementOverviewSchema,
  EngagementPostsQuerySchema,
  EngagementRefreshBodySchema,
  EngagementRefreshResultSchema,
  ReplyBodySchema,
  type CommentReply,
  type CommentsPage,
  type CommentsQuery,
  type EngagementOverview,
  type EngagementPostsQuery,
  type EngagementRefreshBody,
  type EngagementRefreshResult,
  type ReplyBody,
} from '@smm/shared/engagement'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { IdParam, ZBody, ZQuery } from '../../common/zod.decorators.js'
import { EngagementService } from './engagement.service.js'

/** Engagement page (comments monitor). Reads: viewer; reply and refresh: editor (DESIGN §3.4). */
@Controller('engagement')
export class EngagementController {
  constructor(private readonly engagement: EngagementService) {}

  @Get('posts')
  @SandboxLatency(300)
  @ResponseSchema(EngagementOverviewSchema)
  posts(@Ctx() ctx: RequestContext, @ZQuery(EngagementPostsQuerySchema) q: EngagementPostsQuery): Promise<EngagementOverview> {
    return this.engagement.overview(ctx, q)
  }

  @Get('comments')
  @SandboxLatency(250)
  @ResponseSchema(CommentsPageSchema)
  comments(@Ctx() ctx: RequestContext, @ZQuery(CommentsQuerySchema) q: CommentsQuery): Promise<CommentsPage> {
    return this.engagement.comments(ctx, q)
  }

  @Post('comments/:id/reply')
  @HttpCode(201)
  @Roles('editor')
  @SandboxLatency(600)
  @ResponseSchema(CommentReplySchema)
  reply(@Ctx() ctx: RequestContext, @IdParam() id: string, @ZBody(ReplyBodySchema) body: ReplyBody): Promise<CommentReply> {
    return this.engagement.reply(ctx, id, body.text)
  }

  @Post('refresh')
  @HttpCode(200)
  @Roles('editor')
  @SandboxLatency(900)
  @ResponseSchema(EngagementRefreshResultSchema)
  refresh(@Ctx() ctx: RequestContext, @ZBody(EngagementRefreshBodySchema) body: EngagementRefreshBody): Promise<EngagementRefreshResult> {
    return this.engagement.refresh(ctx, body)
  }
}
