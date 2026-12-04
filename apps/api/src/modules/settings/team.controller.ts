import { Controller, Delete, Get, HttpCode, Patch, Post, Req, Res } from '@nestjs/common'
import {
  AcceptInviteBodySchema,
  ChangeRoleBodySchema,
  InviteBodySchema,
  InviteLinkSchema,
  ResentInviteSchema,
  TeamListSchema,
  TeamMemberSchema,
  type AcceptInviteBody,
  type ChangeRoleBody,
  type InviteBody,
  type InviteLink,
  type ResentInvite,
  type TeamMember,
} from '@smm/shared/settings'
import type { Request, Response } from 'express'
import { Public } from '../../common/public.decorator.js'
import { Ctx, type RequestContext } from '../../common/request-context.js'
import { ResponseSchema } from '../../common/response-schema.js'
import { Roles } from '../../common/roles.decorator.js'
import { SandboxLatency } from '../../common/sandbox-latency.interceptor.js'
import { IdParam, ZBody } from '../../common/zod.decorators.js'
import { TeamService } from './team.service.js'

/** #51–#55b `/api/settings/team` */
@Controller('settings/team')
export class TeamController {
  constructor(private readonly team: TeamService) {}

  /** #51 */
  @Get()
  @SandboxLatency(250)
  @ResponseSchema(TeamListSchema)
  list(@Ctx() ctx: RequestContext): Promise<TeamMember[]> {
    return this.team.list(ctx)
  }

  /** #52 → 201 */
  @Post('invites')
  @Roles('admin')
  @SandboxLatency(500)
  @ResponseSchema(TeamMemberSchema)
  invite(@Ctx() ctx: RequestContext, @ZBody(InviteBodySchema) body: InviteBody): Promise<TeamMember> {
    return this.team.invite(ctx, body)
  }

  /** #55 */
  @Post('invites/:id/resend')
  @HttpCode(200)
  @Roles('admin')
  @SandboxLatency(500)
  @ResponseSchema(ResentInviteSchema)
  resend(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<ResentInvite> {
    return this.team.resend(ctx, id)
  }

  /** #55b */
  @Post('invites/:id/link')
  @HttpCode(200)
  @Roles('admin')
  @ResponseSchema(InviteLinkSchema)
  link(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<InviteLink> {
    return this.team.link(ctx, id)
  }

  /** #53 (member user id or invite id) */
  @Patch(':id')
  @Roles('admin')
  @SandboxLatency(400)
  @ResponseSchema(TeamMemberSchema)
  changeRole(@Ctx() ctx: RequestContext, @IdParam() id: string, @ZBody(ChangeRoleBodySchema) body: ChangeRoleBody): Promise<TeamMember> {
    return this.team.changeRole(ctx, id, body.role)
  }

  /** #54 → 204 (member user id or invite id) */
  @Delete(':id')
  @HttpCode(204)
  @Roles('admin')
  @SandboxLatency(500)
  remove(@Ctx() ctx: RequestContext, @IdParam() id: string): Promise<void> {
    return this.team.remove(ctx, id)
  }
}

/** #55c `POST /api/invites/accept` (public; the token is the credential). */
@Controller('invites')
export class InvitesController {
  constructor(private readonly team: TeamService) {}

  @Public()
  @Post('accept')
  @HttpCode(204)
  accept(@ZBody(AcceptInviteBodySchema) body: AcceptInviteBody, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    return this.team.accept(body.token, { req, res })
  }
}
