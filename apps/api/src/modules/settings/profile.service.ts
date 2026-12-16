import { Injectable } from '@nestjs/common'
import type { DateFormat, Profile, ProfileTimeZone, ProfileUpdate } from '@smm/shared/settings'
import { notFound } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import { Prisma } from '../../generated/prisma/client.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { DriveImageResolver, parseDriveImage } from './drive-images.js'

type UserRow = { name: string; email: string; photo: unknown; timeZone: string; dateFormat: string }

/** Response in the web's key order: fullName, email, photo, timeZone, dateFormat. */
const toProfile = (u: UserRow): Profile => ({
  fullName: u.name,
  email: u.email,
  photo: parseDriveImage(u.photo),
  timeZone: u.timeZone as ProfileTimeZone,
  dateFormat: u.dateFormat as DateFormat,
})

/** Settings › Profile (#56) — the caller's own user row. The email is the Google address and never changes here. */
@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly images: DriveImageResolver,
  ) {}

  async get(ctx: RequestContext): Promise<Profile> {
    const user = await this.prisma.user.findUnique({ where: { id: ctx.userId } })
    if (!user) throw notFound('Your account no longer exists.')
    return toProfile(user)
  }

  async update(ctx: RequestContext, v: ProfileUpdate): Promise<Profile> {
    const user = await this.prisma.user.findUnique({ where: { id: ctx.userId } })
    if (!user) throw notFound('Your account no longer exists.')
    const photo = await this.images.resolve(ctx.workspaceId, v.photo, parseDriveImage(user.photo), 'photo')
    const saved = await this.prisma.user.update({
      where: { id: user.id },
      data: { name: v.fullName, photo: photo ?? Prisma.DbNull, timeZone: v.timeZone, dateFormat: v.dateFormat },
    })
    return toProfile(saved)
  }
}
