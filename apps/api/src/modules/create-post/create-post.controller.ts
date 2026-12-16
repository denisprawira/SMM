import { Controller, Get, Headers, HttpCode, Post, Put } from '@nestjs/common'
import { CreatePostBodySchema, DraftSchema, SaveDraftBodySchema, SaveDraftResultSchema, ScheduleResultSchema, type CreatePostBody, type SaveDraftBody } from '@smm/shared/create-post'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { ZBody } from '../../common/zod.decorators.js'
import { CreatePostService } from './create-post.service.js'

@Controller('drafts')
@Roles('contributor')
export class DraftController {
  constructor(private readonly createPost: CreatePostService) {}

  @Get('current')
  @ResponseSchema(DraftSchema)
  current(@Ctx() ctx: RequestContext) {
    return this.createPost.current(ctx)
  }

  @Put('current')
  @HttpCode(200)
  @ResponseSchema(SaveDraftResultSchema)
  save(@Ctx() ctx: RequestContext, @ZBody(SaveDraftBodySchema) body: SaveDraftBody) {
    return this.createPost.save(ctx, body.draft)
  }
}

@Controller('posts')
@Roles('contributor')
export class CreatePostController {
  constructor(private readonly createPost: CreatePostService) {}

  @Post()
  @ResponseSchema(ScheduleResultSchema)
  create(@Ctx() ctx: RequestContext, @ZBody(CreatePostBodySchema) body: CreatePostBody, @Headers('idempotency-key') idempotencyKey?: string) {
    return this.createPost.create(ctx, body, idempotencyKey)
  }
}
