import { Controller, Delete, Get, HttpCode, Post, Req, Res } from '@nestjs/common'
import {
  AccountIdsBodySchema,
  ConnectAccountBodySchema,
  ConnectAccountResultSchema,
  ReconnectResultSchema,
  SocialAccountListSchema,
  SocialAccountSchema,
  type AccountIdsBody,
  type ConnectAccountBody,
  type ConnectAccountResult,
  type ReconnectResult,
  type SocialAccount,
} from '@smm/shared/accounts'
import type { Request, Response } from 'express'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { IdParam, ZBody } from '../../common/zod.decorators.js'
import { AccountConnectionsService } from './account-connections.service.js'
import { AccountsService } from './accounts.service.js'

/** Social accounts #24–#28, #30–#32 (DESIGN §5.2). Reads: viewer; refresh: editor; everything else: admin. */
@Controller('accounts')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly connections: AccountConnectionsService,
  ) {}

  /** #25 */
  @Get()
  @SandboxLatency(250)
  @ResponseSchema(SocialAccountListSchema)
  async list(@Ctx() ctx: RequestContext): Promise<SocialAccount[]> {
    await this.connections.expireStale(ctx.workspaceId)
    return this.accounts.list(ctx)
  }

  /** #27 → 201 `{ account (connecting), authorizeUrl }` */
  @Post('connections')
  @Roles('admin')
  @HttpCode(201)
  @ResponseSchema(ConnectAccountResultSchema)
  connect(@Ctx() ctx: RequestContext, @ZBody(ConnectAccountBodySchema) body: ConnectAccountBody, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<ConnectAccountResult> {
    return this.connections.connect(ctx, body, { req, res })
  }

  /** #28 — the removed pending row (or, for a reconnect in flight, the restored account). */
  @Delete('connections/:id')
  @Roles('admin')
  @SandboxLatency(250)
  @ResponseSchema(SocialAccountSchema)
  cancel(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<SocialAccount> {
    return this.connections.cancel(ctx, id)
  }

  /** #24 */
  @Post('reconnect')
  @Roles('admin')
  @HttpCode(200)
  @ResponseSchema(ReconnectResultSchema)
  reconnect(@Ctx() ctx: RequestContext, @ZBody(AccountIdsBodySchema) body: AccountIdsBody, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<ReconnectResult> {
    return this.connections.reconnect(ctx, body.accountIds, { req, res })
  }

  /** #30 */
  @Post('refresh')
  @Roles('editor')
  @HttpCode(200)
  @SandboxLatency(900)
  @ResponseSchema(SocialAccountListSchema)
  refresh(@Ctx() ctx: RequestContext, @ZBody(AccountIdsBodySchema) body: AccountIdsBody): Promise<SocialAccount[]> {
    return this.accounts.refresh(ctx, body.accountIds)
  }

  /** #26 (polled while a consent popup is open) */
  @Get(':id')
  @ResponseSchema(SocialAccountSchema)
  async get(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<SocialAccount> {
    await this.connections.expireStale(ctx.workspaceId)
    return this.accounts.get(ctx, id)
  }

  /** #31 */
  @Post(':id/disconnect')
  @Roles('admin')
  @HttpCode(200)
  @SandboxLatency(500)
  @ResponseSchema(SocialAccountSchema)
  disconnect(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<SocialAccount> {
    return this.accounts.disconnect(ctx, id)
  }

  /** #32 */
  @Delete(':id')
  @Roles('admin')
  @SandboxLatency(500)
  @ResponseSchema(SocialAccountSchema)
  remove(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<SocialAccount> {
    return this.accounts.remove(ctx, id)
  }
}
