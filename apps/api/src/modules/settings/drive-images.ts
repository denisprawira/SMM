import { Injectable } from '@nestjs/common'
import { DriveImageSchema, type DriveImage } from '@smm/shared/settings'
import { AppError } from '../../common/app-errors.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'

/** Stored `Workspace.logo` / `User.photo` JSON → `{ id, name, tone }` (fixed key order) or null. */
export function parseDriveImage(value: unknown): DriveImage | null {
  const r = DriveImageSchema.safeParse(value)
  return r.success ? { id: r.data.id, name: r.data.name, tone: r.data.tone } : null
}

/**
 * Validates a logo / profile photo pick against the Drive index (DESIGN §5.3, REVIEW W1-2): the file must be an
 * indexed, non-trashed image of this workspace's connected Drive. The stored snapshot uses the index's name and tone.
 * Re-saving the image already stored is always accepted, so a disconnected Drive never blocks other changes.
 */
@Injectable()
export class DriveImageResolver {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(workspaceId: string, picked: DriveImage | null, current: DriveImage | null, field: 'logo' | 'photo'): Promise<DriveImage | null> {
    if (!picked) return null
    if (current && current.id === picked.id) return current
    const conn = await this.prisma.driveConnection.findUnique({ where: { workspaceId }, select: { id: true, connected: true } })
    if (!conn?.connected) throw AppError.of('UNPROCESSABLE', 'Connect Google Drive to choose an image.', { field })
    const file = await this.prisma.driveFile.findFirst({
      where: { connectionId: conn.id, driveId: picked.id, kind: 'image', trashed: false },
      select: { driveId: true, name: true, tone: true },
    })
    if (!file) throw AppError.of('UNPROCESSABLE', 'Pick an image from your connected Drive.', { field, id: picked.id })
    return { id: file.driveId, name: file.name, tone: file.tone }
  }
}
