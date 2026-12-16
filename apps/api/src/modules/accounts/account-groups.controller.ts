import { Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common'
import { AccountGroupBodySchema, AccountGroupSchema, AccountGroupsSchema, type AccountGroup, type AccountGroupBody } from '@smm/shared/accounts'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { IdParam, ZBody } from '../../common/zod.decorators.js'
import { AccountGroupsService } from './account-groups.service.js'

/** Account groups: read by everyone, managed by editors. */
@Controller('account-groups')
export class AccountGroupsController {
  constructor(private readonly groups: AccountGroupsService) {}

  @Get()
  @ResponseSchema(AccountGroupsSchema)
  list(@Ctx() ctx: RequestContext): Promise<AccountGroup[]> {
    return this.groups.list(ctx)
  }

  @Post()
  @Roles('editor')
  @ResponseSchema(AccountGroupSchema)
  create(@Ctx() ctx: RequestContext, @ZBody(AccountGroupBodySchema) body: AccountGroupBody): Promise<AccountGroup> {
    return this.groups.create(ctx, body)
  }

  @Put(':id')
  @Roles('editor')
  @ResponseSchema(AccountGroupSchema)
  update(@Ctx() ctx: RequestContext, @IdParam() id: string, @ZBody(AccountGroupBodySchema) body: AccountGroupBody): Promise<AccountGroup> {
    return this.groups.update(ctx, id, body)
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles('editor')
  remove(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<void> {
    return this.groups.remove(ctx, id)
  }
}
