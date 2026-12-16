import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common'
import { CalendarPostSchema } from '@smm/shared'
import { CalendarPostsQuerySchema, CalendarPostsSchema, DeleteEverywhereResultSchema, RescheduleBodySchema, RetryPostQuerySchema, type CalendarPostsQuery, type RescheduleBody, type RetryPostQuery } from '@smm/shared/calendar'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { IdParam, ZBody, ZQuery } from '../../common/zod.decorators.js'
import { CalendarService } from './calendar.service.js'
import { PlatformDeleteService } from './platform-delete.service.js'

/** Calendar reads (#33) and post-level changes (#35–#39). */
@Controller('calendar')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('posts')
  @ResponseSchema(CalendarPostsSchema)
  posts(@Ctx() ctx: RequestContext, @ZQuery(CalendarPostsQuerySchema) q: CalendarPostsQuery) {
    return this.calendar.posts(ctx, q)
  }
}

@Controller('posts')
export class CalendarPostController {
  constructor(
    private readonly calendar: CalendarService,
    private readonly platformDelete: PlatformDeleteService,
  ) {}

  /** Deletes the live copies on each platform (where its API allows), then the post. */
  @Post(':id/delete-everywhere')
  @Roles('editor')
  @HttpCode(200)
  @ResponseSchema(DeleteEverywhereResultSchema)
  deleteEverywhere(@Ctx() ctx: RequestContext, @IdParam() id: string) {
    return this.platformDelete.deleteEverywhere(ctx, id)
  }

  @Patch(':id/schedule')
  @Roles('editor')
  @HttpCode(200)
  @ResponseSchema(CalendarPostSchema)
  reschedule(@Ctx() ctx: RequestContext, @IdParam() id: string, @ZBody(RescheduleBodySchema) body: RescheduleBody) {
    return this.calendar.reschedule(ctx, id, body)
  }

  @Delete(':id')
  @Roles('editor')
  @ResponseSchema(CalendarPostSchema)
  delete(@Ctx() ctx: RequestContext, @IdParam() id: string) {
    return this.calendar.delete(ctx, id)
  }

  @Post(':id/restore')
  @Roles('editor')
  @HttpCode(200)
  @ResponseSchema(CalendarPostSchema)
  restore(@Ctx() ctx: RequestContext, @IdParam() id: string) {
    return this.calendar.restore(ctx, id)
  }

  @Post(':id/retry')
  @Roles('editor')
  @HttpCode(200)
  @ResponseSchema(CalendarPostSchema)
  retry(@Ctx() ctx: RequestContext, @IdParam() id: string, @ZQuery(RetryPostQuerySchema) q: RetryPostQuery) {
    return this.calendar.retry(ctx, id, q.wait ?? false)
  }

  @Post(':id/approve')
  @Roles('editor')
  @HttpCode(200)
  @ResponseSchema(CalendarPostSchema)
  approve(@Ctx() ctx: RequestContext, @IdParam() id: string) {
    return this.calendar.approve(ctx, id)
  }
}
