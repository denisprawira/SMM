import { Injectable } from '@nestjs/common'
import type { CatalogTimeZone } from '@smm/shared'
import type { WeekStart, WorkspaceSettings } from '@smm/shared/settings'
import { AppError, notFound } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import { Prisma } from '../../generated/prisma/client.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { DriveImageResolver, parseDriveImage } from './drive-images.js'

type WorkspaceRow = { name: string; slug: string; logo: unknown; timeZone: string; weekStart: string }

/** Response in the web's key order: name, slug, logo, timeZone, weekStart (no volatile fields). */
export const toWorkspaceSettings = (ws: WorkspaceRow): WorkspaceSettings => ({
  name: ws.name,
  slug: ws.slug,
  logo: parseDriveImage(ws.logo),
  timeZone: ws.timeZone as CatalogTimeZone,
  weekStart: ws.weekStart as WeekStart,
})

const slugTaken = (slug: string) => AppError.of('SLUG_TAKEN', `relay.app/${slug} is already taken. Try another URL.`, { field: 'slug' })

/** Settings › Workspace (#50). */
@Injectable()
export class WorkspaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly images: DriveImageResolver,
  ) {}

  async get(ctx: RequestContext): Promise<WorkspaceSettings> {
    const ws = await this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId } })
    if (!ws) throw notFound('Your workspace no longer exists.')
    return toWorkspaceSettings(ws)
  }

  /** Client rules are enforced by the body schema; here: slug uniqueness (409) and the logo pick (422). */
  async update(ctx: RequestContext, v: WorkspaceSettings): Promise<WorkspaceSettings> {
    const ws = await this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId } })
    if (!ws) throw notFound('Your workspace no longer exists.')
    if (v.slug !== ws.slug && (await this.prisma.workspace.findFirst({ where: { slug: v.slug, id: { not: ws.id } }, select: { id: true } }))) throw slugTaken(v.slug)
    const logo = await this.images.resolve(ws.id, v.logo, parseDriveImage(ws.logo), 'logo')
    try {
      const saved = await this.prisma.workspace.update({
        where: { id: ws.id },
        data: { name: v.name, slug: v.slug, logo: logo ?? Prisma.DbNull, timeZone: v.timeZone, weekStart: v.weekStart },
      })
      return toWorkspaceSettings(saved)
    } catch (e) {
      // Lost a race for the same slug.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw slugTaken(v.slug)
      throw e
    }
  }
}
