import { Injectable } from '@nestjs/common'
import type { ConnectionStatus, Platform } from '@smm/shared'
import type { IntegrationsData, PlatformHealth, PublishingDefaultKey, PublishingDefaults } from '@smm/shared/settings'
import { notFound } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { folderPath, platformIntegrations } from './settings-format.js'

/** Relay asks for the full `drive` scope; connections made before that keep `drive.readonly` until reconnected. */
const FULL_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive'

/** Key order: autoRetry, stagger, requireApproval. */
const toDefaults = (ws: { autoRetry: boolean; stagger: boolean; requireApproval: boolean }): PublishingDefaults => ({
  autoRetry: ws.autoRetry,
  stagger: ws.stagger,
  requireApproval: ws.requireApproval,
})

/** Settings › Social integrations (#61) and publishing defaults (#62). */
@Injectable()
export class IntegrationsService {
  constructor(private readonly prisma: PrismaService) {}

  /** #61 — Drive content folder path, one row per platform API (counts from accounts, health from the status poller). */
  async get(ctx: RequestContext): Promise<IntegrationsData> {
    const [ws, drive, accounts, statuses] = await Promise.all([
      this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { autoRetry: true, stagger: true, requireApproval: true } }),
      this.prisma.driveConnection.findUnique({ where: { workspaceId: ctx.workspaceId }, select: { id: true, contentFolderId: true, scope: true } }),
      this.prisma.socialAccount.findMany({ where: { workspaceId: ctx.workspaceId, deletedAt: null }, select: { platform: true, status: true }, orderBy: { position: 'asc' } }),
      this.prisma.platformStatus.findMany(),
    ])
    if (!ws) throw notFound('Your workspace no longer exists.')
    let folder = 'Not connected'
    if (drive) {
      const folders = await this.prisma.driveFolder.findMany({ where: { connectionId: drive.id }, select: { driveId: true, name: true, parentDriveId: true } })
      folder = folderPath(drive.contentFolderId, folders) ?? drive.contentFolderId
    }
    const health = new Map(statuses.map((s) => [s.platform as Platform, { health: s.health as PlatformHealth, label: s.label }]))
    return {
      drive: { folder, access: drive?.scope.split(/\s+/).includes(FULL_DRIVE_SCOPE) ? 'full access' : 'read-only access' },
      platforms: platformIntegrations(
        accounts.map((a) => ({ platform: a.platform as Platform, status: a.status as ConnectionStatus })),
        health,
      ),
      defaults: toDefaults(ws),
    }
  }

  /** #62 — one switch; returns every default. */
  async setDefault(ctx: RequestContext, key: PublishingDefaultKey, on: boolean): Promise<PublishingDefaults> {
    const ws = await this.prisma.workspace.update({ where: { id: ctx.workspaceId }, data: { [key]: on }, select: { autoRetry: true, stagger: true, requireApproval: true } })
    return toDefaults(ws)
  }
}
