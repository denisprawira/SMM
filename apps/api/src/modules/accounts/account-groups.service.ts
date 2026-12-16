import { Injectable } from '@nestjs/common'
import type { AccountGroup, AccountGroupBody } from '@smm/shared/accounts'
import { badRequest, notFound } from '../../common/app-errors.js'
import { canAccessAccount, type RequestContext } from '../../common/request-context.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'

/**
 * Account groups — cross-platform sets of accounts. Create post selects a group's accounts in one click, and the same
 * rows drive the Analytics / Overview account filter (`key` is that filter's URL value, `label` its name).
 */
@Injectable()
export class AccountGroupsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(ctx: RequestContext): Promise<AccountGroup[]> {
    const rows = await this.prisma.accountGroup.findMany({
      where: { workspaceId: ctx.workspaceId },
      orderBy: { position: 'asc' },
      include: { members: { where: { account: { deletedAt: null } }, select: { accountId: true }, orderBy: { account: { position: 'asc' } } } },
    })
    return rows.map((g) => ({ id: g.id, name: g.label, accountIds: g.members.map((m) => m.accountId).filter((id) => canAccessAccount(ctx, id)) }))
  }

  async create(ctx: RequestContext, body: AccountGroupBody): Promise<AccountGroup> {
    const accounts = await this.accounts(ctx, body.accountIds)
    const existing = await this.prisma.accountGroup.findMany({ where: { workspaceId: ctx.workspaceId }, select: { key: true, position: true } })
    const group = await this.prisma.accountGroup.create({
      data: {
        workspaceId: ctx.workspaceId,
        key: uniqueKey(body.name, new Set(existing.map((e) => e.key))),
        label: body.name,
        platforms: platformsOf(accounts),
        position: Math.max(-1, ...existing.map((e) => e.position)) + 1,
        members: { create: accounts.map((a) => ({ accountId: a.id })) },
      },
    })
    return { id: group.id, name: group.label, accountIds: accounts.map((a) => a.id) }
  }

  /** Rename and/or change members; the filter `key` stays, so saved Analytics links keep working. */
  async update(ctx: RequestContext, id: string, body: AccountGroupBody): Promise<AccountGroup> {
    const group = await this.prisma.accountGroup.findFirst({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true } })
    if (!group) throw notFound('That group no longer exists.')
    const accounts = await this.accounts(ctx, body.accountIds)
    await this.prisma.$transaction([
      this.prisma.accountGroupMember.deleteMany({ where: { groupId: id } }),
      this.prisma.accountGroup.update({
        where: { id },
        data: { label: body.name, platforms: platformsOf(accounts), members: { create: accounts.map((a) => ({ accountId: a.id })) } },
      }),
    ])
    return { id, name: body.name, accountIds: accounts.map((a) => a.id) }
  }

  async remove(ctx: RequestContext, id: string): Promise<void> {
    const r = await this.prisma.accountGroup.deleteMany({ where: { id, workspaceId: ctx.workspaceId } })
    if (!r.count) throw notFound('That group no longer exists.')
  }

  /** The workspace's live accounts behind `ids`, in account order; an unknown, removed or inaccessible id is rejected. */
  private async accounts(ctx: RequestContext, ids: string[]) {
    const unique = [...new Set(ids)]
    const rows = await this.prisma.socialAccount.findMany({
      where: { id: { in: unique }, workspaceId: ctx.workspaceId, deletedAt: null },
      select: { id: true, platform: true },
      orderBy: { position: 'asc' },
    })
    if (rows.length !== unique.length || unique.some((id) => !canAccessAccount(ctx, id))) throw badRequest('Some of those accounts aren’t available any more. Refresh and try again.')
    return rows
  }
}

const platformsOf = <P>(accounts: { platform: P }[]): P[] => [...new Set(accounts.map((a) => a.platform))]

/** "Pixel Illusion!" → "pixel-illusion" (the Analytics filter URL value), unique in the workspace. */
function uniqueKey(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56) || 'group'
  let key = base
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`
  return key
}
