import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  childFolders,
  DRIVE_RECENT_LIMIT,
  DRIVE_ROOT_ID,
  DRIVE_VIEW_TITLE,
  folderById,
  folderPath,
  isDriveView,
  subtreeIds,
  type DriveFile,
  type DriveFolder,
  type DriveImages,
  type DriveListing,
  type DriveState,
  type DriveSyncResult,
} from '@smm/shared/drive'
import { AppError, badRequest, notFound } from '../../common/app-errors.js'
import type { RequestContext } from '../../common/request-context.js'
import type { DriveConnection, Prisma } from '../../generated/prisma/client.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { TokenCipher } from '../../infra/crypto/token-cipher.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { isProviderError } from '../../providers/provider-errors.js'
import { DRIVE_PROVIDER, OAUTH_PROVIDERS, type DriveCreds, type DriveProvider, type OAuthProvider, type RegistryOAuthProviderId, type TokenSet } from '../../providers/provider.types.js'
import { TokenService } from '../../providers/token.service.js'
import { TargetTransitionsService } from '../publishing/core/target-transitions.service.js'
import { buildDriveState, canEditDrive, chainOf, DRIVE_FULL_SCOPE, depthFirst, fitsAvatar, resolveContentFolder, toFileDto } from './drive-format.js'
import { DriveIndexService } from './drive-index.service.js'

/** Newest first; Drive listing order breaks ties (reproduces the mock's stable sort). */
const NEWEST_FIRST: Prisma.DriveFileOrderByWithRelationInput[] = [{ modifiedAt: 'desc' }, { indexOrder: 'asc' }]
const SANDBOX_TOKEN_TTL_MS = 50 * 86_400_000

export const driveNotConnected = () => AppError.of('DRIVE_NOT_CONNECTED', 'Google Drive is not connected. Connect it to browse your media.')
export const folderNotFound = (id: string) => notFound(`No Drive folder with id “${id}”.`)

/** A provider failure as an API error: reauth → 424, missing file → 404, everything else → 503. */
export function driveProviderError(e: unknown): Error {
  if (!isProviderError(e)) return e as Error
  if (e.code === 'ERR_REAUTH_REQUIRED' || e.code === 'ERR_TOKEN_EXPIRED') return AppError.of('DRIVE_REAUTH_REQUIRED', 'Google Drive needs to be reconnected.')
  if (e.code === 'ERR_FILE_MISSING') return notFound('That file is no longer in Google Drive.')
  return new AppError(503, 'PROVIDER_UNAVAILABLE', 'Google Drive is unavailable right now. Try again in a moment.', { platform: 'drive', providerStatus: e.providerStatus ?? null })
}

export const driveReadOnly = () =>
  AppError.of('DRIVE_READ_ONLY', 'Google Drive is connected read-only. Reconnect it to let Relay rename, delete and create folders.')

/** A failed Drive edit: Google refusing it (no edit right on a shared file…) → 403, a vanished item → 404. */
function driveEditError(e: unknown): Error {
  if (isProviderError(e) && e.providerStatus === 403) return AppError.of('FORBIDDEN', 'Google Drive did not allow this change. You may not have edit access to that item.')
  if (isProviderError(e) && e.providerStatus === 404) return notFound('That item is no longer in Google Drive.')
  return driveProviderError(e)
}

/** Identity + tokens of a completed Google Drive consent (sandbox: synthesized). */
export type DriveGrant = { email: string; sub: string; tokens: Pick<TokenSet, 'accessToken' | 'refreshToken' | 'expiresAt'>; scope?: string }

/**
 * Drive & Library (DESIGN §5.3 "Drive", endpoints #14–#23b). Everything is scoped by `ctx.workspaceId` through the
 * workspace's single `DriveConnection`; ids are Drive ids of that connection, so another workspace's ids are 404s.
 */
@Injectable()
export class DriveService {
  private readonly logger = new Logger(DriveService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly tokens: TokenService,
    private readonly cipher: TokenCipher,
    private readonly index: DriveIndexService,
    private readonly transitions: TargetTransitionsService,
    @Inject(DRIVE_PROVIDER) private readonly drive: DriveProvider,
    @Inject(OAUTH_PROVIDERS) private readonly oauth: Record<RegistryOAuthProviderId, OAuthProvider>,
  ) {}

  /* ── Reads ───────────────────────────────────────────────────────── */

  /** #14 — always 200 (`connected: false` when disconnected or never connected). */
  async state(ctx: Pick<RequestContext, 'workspaceId'>): Promise<DriveState> {
    const [ws, conn] = await Promise.all([
      this.prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { timeZone: true } }),
      this.prisma.driveConnection.findUnique({ where: { workspaceId: ctx.workspaceId } }),
    ])
    const folders = conn ? await this.folderRows(conn.id) : []
    return buildDriveState({ conn, folders, timeZone: ws?.timeZone ?? 'UTC', scheduledPosts: await this.scheduledPosts(ctx.workspaceId) })
  }

  /**
   * Upcoming posts whose media are Drive references (12 in the seed): non-deleted posts with a scheduled target in the
   * future and no target already going out (processing, published or failed). Paused targets still count.
   */
  async scheduledPosts(workspaceId: string): Promise<number> {
    return this.prisma.post.count({
      where: {
        workspaceId,
        deletedAt: null,
        media: { some: { driveFileId: { not: '' }, NOT: { driveFileId: { startsWith: 'loc_' } } } },
        AND: [{ targets: { some: { status: 'scheduled', scheduledAt: { gt: this.clock.now() } } } }, { targets: { none: { status: { in: ['processing', 'published', 'failed'] } } } }],
      },
    })
  }

  /** #15 — the whole tree incl. My Drive, depth-first by position. */
  async folders(ctx: Pick<RequestContext, 'workspaceId'>): Promise<DriveFolder[]> {
    const conn = await this.requireConnected(ctx.workspaceId)
    return this.folderRows(conn.id)
  }

  /** #16 — a folder (chain, direct child folders, direct media) or a view (`shared` | `recent` | `starred`). */
  async listing(ctx: Pick<RequestContext, 'workspaceId'>, id: string): Promise<DriveListing> {
    const conn = await this.requireConnected(ctx.workspaceId)
    if (isDriveView(id)) {
      const where: Prisma.DriveFileWhereInput = { connectionId: conn.id, trashed: false, ...(id === 'starred' ? { starred: true } : id === 'shared' ? { sharedWithMe: true } : {}) }
      const rows = await this.prisma.driveFile.findMany({ where, orderBy: NEWEST_FIRST, ...(id === 'recent' ? { take: DRIVE_RECENT_LIMIT } : {}) })
      const title = DRIVE_VIEW_TITLE[id]
      return { id, title, chain: [{ id, name: title }], folders: [], files: rows.map(toFileDto) }
    }
    const folders = await this.folderRows(conn.id)
    const folder = folderById(folders, id)
    if (!folder) throw folderNotFound(id)
    const files = await this.prisma.driveFile.findMany({ where: { connectionId: conn.id, parentDriveId: id, trashed: false }, orderBy: { indexOrder: 'asc' } })
    return { id: folder.id, title: folder.name, chain: chainOf(folders, folder.id), folders: childFolders(folders, folder.id), files: files.map(toFileDto) }
  }

  /** #17 — indexed media by id, in input order; unknown or trashed ids are omitted. */
  async filesByIds(ctx: Pick<RequestContext, 'workspaceId'>, ids: string[]): Promise<DriveFile[]> {
    const conn = await this.requireConnected(ctx.workspaceId)
    const unique = [...new Set(ids)]
    if (unique.length === 0) return []
    const rows = await this.prisma.driveFile.findMany({ where: { connectionId: conn.id, driveId: { in: unique }, trashed: false } })
    const byId = new Map(rows.map((r) => [r.driveId, toFileDto(r)]))
    return unique.flatMap((id) => byId.get(id) ?? [])
  }

  /** Same-origin authenticated thumbnail stream for a file in this workspace's indexed Drive. */
  async thumbnail(ctx: Pick<RequestContext, 'workspaceId'>, fileId: string, size?: number) {
    const conn = await this.requireConnected(ctx.workspaceId)
    const row = await this.prisma.driveFile.findUnique({ where: { connectionId_driveId: { connectionId: conn.id, driveId: fileId } } })
    if (!row || row.trashed) throw notFound('That file is no longer in Google Drive.')
    if (!this.drive.openThumbnail) throw notFound('This Drive provider does not supply thumbnails.')
    try {
      const result = await this.drive.openThumbnail(this.index.creds(conn), fileId, size)
      if (!result) throw notFound('This file has no Drive thumbnail.')
      return result
    } catch (e) {
      throw e instanceof AppError ? e : driveProviderError(e)
    }
  }

  /**
   * #18 — logo / profile-photo candidates: near-square images directly in the brand folder (the content folder when no
   * brand folder is set), in Drive listing order.
   */
  async images(ctx: Pick<RequestContext, 'workspaceId'>): Promise<DriveImages> {
    const conn = await this.requireConnected(ctx.workspaceId)
    const folders = await this.folderRows(conn.id)
    const folderId = conn.brandFolderId && folderById(folders, conn.brandFolderId) ? conn.brandFolderId : resolveContentFolder(folders, conn.contentFolderId).id
    const rows = await this.prisma.driveFile.findMany({ where: { connectionId: conn.id, parentDriveId: folderId, kind: 'image', trashed: false }, orderBy: { indexOrder: 'asc' } })
    return { path: folderPath(folders, folderId), images: rows.filter(fitsAvatar).map((r) => ({ id: r.driveId, name: r.name, tone: r.tone })) }
  }

  /** #23b — every video/image in the folder's subtree (default: the content folder), newest first. */
  async libraryFiles(ctx: Pick<RequestContext, 'workspaceId'>, folderId?: string): Promise<DriveFile[]> {
    const conn = await this.requireConnected(ctx.workspaceId)
    const folders = await this.folderRows(conn.id)
    const root = folderId ?? resolveContentFolder(folders, conn.contentFolderId).id
    if (folderId !== undefined && !folderById(folders, folderId)) throw folderNotFound(folderId)
    const ids = subtreeIds(folders, root)
    const rows = await this.prisma.driveFile.findMany({ where: { connectionId: conn.id, parentDriveId: { in: [...ids] }, trashed: false }, orderBy: NEWEST_FIRST })
    return rows.map(toFileDto)
  }

  /* ── Mutations ───────────────────────────────────────────────────── */

  /**
   * Completes a Drive consent: (re)connect the workspace's connection, keep `connectedSince` (set on first connect)
   * and the content folder when it is the same Google account, store the tokens, resume Drive-paused targets and
   * queue an index of the Drive.
   */
  async completeConnect(ctx: Pick<RequestContext, 'workspaceId' | 'userId'>, grant: DriveGrant): Promise<DriveConnection> {
    const now = this.clock.now()
    const existing = await this.prisma.driveConnection.findUnique({ where: { workspaceId: ctx.workspaceId } })
    const sameAccount = !!existing && (existing.googleSub && grant.sub ? existing.googleSub === grant.sub : existing.googleEmail === grant.email)
    let conn: DriveConnection
    if (!existing) {
      conn = await this.prisma.driveConnection.create({
        data: { workspaceId: ctx.workspaceId, connected: true, googleEmail: grant.email, googleSub: grant.sub, connectedSince: now, lastSyncedAt: now, contentFolderId: DRIVE_ROOT_ID, ...(grant.scope ? { scope: grant.scope } : {}) },
      })
    } else {
      if (!sameAccount) {
        // Another Google account: its folder ids mean nothing here, start a fresh index.
        await this.prisma.driveFile.deleteMany({ where: { connectionId: existing.id } })
        await this.prisma.driveFolder.deleteMany({ where: { connectionId: existing.id } })
      }
      conn = await this.prisma.driveConnection.update({
        where: { id: existing.id },
        data: {
          connected: true,
          googleEmail: grant.email,
          googleSub: grant.sub,
          disconnectedAt: null,
          lastSyncedAt: now,
          ...(grant.scope ? { scope: grant.scope } : {}),
          ...(sameAccount ? {} : { contentFolderId: DRIVE_ROOT_ID, brandFolderId: null, changesPageToken: null }),
        },
      })
    }
    await this.tokens.storeDriveTokens(conn.id, { ...grant.tokens, scopes: grant.scope ? grant.scope.split(/\s+/) : [] })
    await this.transitions.resumeForDrive(ctx.workspaceId, ctx.userId)
    await this.index.enqueue({ kind: 'connect', connectionId: conn.id })
    return conn
  }

  /** Sandbox consent (no Google screen): the stored Google identity, or the signed-in user's email on first connect. */
  async sandboxGrant(ctx: Pick<RequestContext, 'workspaceId' | 'userId'>): Promise<DriveGrant> {
    const [existing, user] = await Promise.all([
      this.prisma.driveConnection.findUnique({ where: { workspaceId: ctx.workspaceId } }),
      this.prisma.user.findUnique({ where: { id: ctx.userId }, select: { email: true } }),
    ])
    const sub = existing?.googleSub ?? `sbx_google_${ctx.userId}`
    return {
      email: existing?.googleEmail || user?.email || '',
      sub,
      tokens: { accessToken: `sandbox-access-${sub}`, refreshToken: `sandbox-refresh-${sub}`, expiresAt: new Date(this.clock.nowMs() + SANDBOX_TOKEN_TTL_MS) },
      // Same grant as the live consent screen, so a sandbox (re)connect can edit too.
      scope: `openid email ${DRIVE_FULL_SCOPE}`,
    }
  }

  /** #21 — revoke (best effort), clear tokens, keep email/folder/storage, pause scheduled targets with Drive media. */
  async disconnect(ctx: Pick<RequestContext, 'workspaceId' | 'userId'>): Promise<DriveState> {
    const conn = await this.requireConnected(ctx.workspaceId)
    const token = this.revocableToken(conn)
    if (token) {
      try {
        await this.oauth['google-drive'].revoke(token)
      } catch (e) {
        this.logger.warn(`Drive token revoke failed for ${conn.id}: ${(e as Error).message}`)
      }
    }
    const now = this.clock.now()
    const r = await this.prisma.driveConnection.updateMany({
      where: { id: conn.id, connected: true },
      data: { connected: false, disconnectedAt: now, accessTokenEnc: null, refreshTokenEnc: null, tokenExpiresAt: null },
    })
    if (r.count === 0) throw driveNotConnected()
    await this.transitions.pauseForDrive(ctx.workspaceId, ctx.userId)
    return this.state(ctx)
  }

  /** #22 — re-index the content subtree, refresh storage usage, `lastSyncedAt = now`; `changes` = rows that changed. */
  async sync(ctx: Pick<RequestContext, 'workspaceId'>): Promise<DriveSyncResult> {
    const conn = await this.requireConnected(ctx.workspaceId)
    const folders = await this.folderRows(conn.id)
    const contentId = resolveContentFolder(folders, conn.contentFolderId).id
    let changes: number
    try {
      changes = await this.index.indexSubtree(conn.id, contentId)
      const about = await this.drive.about(this.index.creds(conn))
      await this.prisma.driveConnection.update({
        where: { id: conn.id },
        data: { lastSyncedAt: this.clock.now(), ...this.index.storage(about, { videosBytes: conn.videosBytes, imagesBytes: conn.imagesBytes }) },
      })
    } catch (e) {
      throw driveProviderError(e)
    }
    return { ...(await this.state(ctx)), changes }
  }

  /** #23 — point the Library at another indexed folder (not a view, not My Drive), then index that subtree. */
  async changeFolder(ctx: Pick<RequestContext, 'workspaceId'>, folderId: string): Promise<DriveState> {
    if (isDriveView(folderId)) throw badRequest('Pick a folder — Shared with me, Recent and Starred are views, not folders.')
    if (folderId === DRIVE_ROOT_ID) throw badRequest('Pick a folder inside My Drive, not My Drive itself.')
    const conn = await this.requireConnected(ctx.workspaceId)
    const folder = await this.prisma.driveFolder.findUnique({ where: { connectionId_driveId: { connectionId: conn.id, driveId: folderId } } })
    if (!folder) throw folderNotFound(folderId)
    await this.prisma.driveConnection.update({ where: { id: conn.id }, data: { contentFolderId: folderId, lastSyncedAt: this.clock.now() } })
    await this.index.enqueue({ kind: 'subtree', connectionId: conn.id, folderId })
    return this.state(ctx)
  }

  /* ── Edits (the full `drive` scope; DESIGN §5.3 "Drive") ──────────── */

  /** `PATCH /api/drive/files/:id` — rename a media file in the customer's Drive. */
  async renameFile(ctx: Pick<RequestContext, 'workspaceId'>, fileId: string, name: string): Promise<DriveFile> {
    const conn = await this.requireEditable(ctx.workspaceId)
    const row = await this.indexedFile(conn.id, fileId)
    const item = await this.editDrive(() => this.drive.rename(this.index.creds(conn), fileId, name))
    // A rename never moves the file: keep the indexed parent (a shared file's real parent is not in the index).
    await this.index.apply(conn.id, [{ ...item, parents: [row.parentDriveId] }])
    return toFileDto(await this.indexedFile(conn.id, fileId))
  }

  /**
   * `DELETE /api/drive/files/:id` — to the Drive trash (restorable in Google Drive for 30 days). Refused while a post
   * that is still to go out uses the file, which would otherwise fail to publish.
   */
  async trashFile(ctx: Pick<RequestContext, 'workspaceId'>, fileId: string): Promise<void> {
    const conn = await this.requireEditable(ctx.workspaceId)
    await this.indexedFile(conn.id, fileId)
    const inUse = await this.prisma.post.count({
      where: { workspaceId: ctx.workspaceId, deletedAt: null, media: { some: { driveFileId: fileId } }, targets: { some: { status: { in: ['scheduled', 'processing'] } } } },
    })
    if (inUse) throw AppError.of('CONFLICT', `${inUse === 1 ? 'A scheduled post uses' : `${inUse} scheduled posts use`} this file. Change their media or cancel them first.`)
    await this.editDrive(() => this.drive.trash(this.index.creds(conn), fileId))
    await this.index.apply(conn.id, [], [fileId])
  }

  /** `POST /api/drive/folders` — a new folder inside an indexed folder or My Drive. */
  async createFolder(ctx: Pick<RequestContext, 'workspaceId'>, parentId: string, name: string): Promise<DriveFolder> {
    if (isDriveView(parentId)) throw badRequest('Pick a folder — Shared with me, Recent and Starred are views, not folders.')
    const conn = await this.requireEditable(ctx.workspaceId)
    if (parentId !== DRIVE_ROOT_ID) await this.indexedFolder(conn.id, parentId)
    const item = await this.editDrive(() => this.drive.createFolder(this.index.creds(conn), parentId, name))
    await this.index.apply(conn.id, [{ ...item, parents: [parentId] }])
    return this.folderDto(conn.id, item.id)
  }

  /** `PATCH /api/drive/folders/:id` — rename a folder (not My Drive). */
  async renameFolder(ctx: Pick<RequestContext, 'workspaceId'>, folderId: string, name: string): Promise<DriveFolder> {
    if (folderId === DRIVE_ROOT_ID || isDriveView(folderId)) throw badRequest('My Drive and the Drive views cannot be renamed.')
    const conn = await this.requireEditable(ctx.workspaceId)
    const row = await this.indexedFolder(conn.id, folderId)
    const item = await this.editDrive(() => this.drive.rename(this.index.creds(conn), folderId, name))
    await this.index.apply(conn.id, [{ ...item, parents: [row.parentDriveId ?? DRIVE_ROOT_ID] }])
    return this.folderDto(conn.id, folderId)
  }

  private async requireEditable(workspaceId: string): Promise<DriveConnection> {
    const conn = await this.requireConnected(workspaceId)
    if (!canEditDrive(conn.scope)) throw driveReadOnly()
    return conn
  }

  private async indexedFile(connectionId: string, fileId: string) {
    const row = await this.prisma.driveFile.findUnique({ where: { connectionId_driveId: { connectionId, driveId: fileId } } })
    if (!row || row.trashed) throw notFound('That file is no longer in Google Drive.')
    return row
  }

  private async indexedFolder(connectionId: string, folderId: string) {
    const row = await this.prisma.driveFolder.findUnique({ where: { connectionId_driveId: { connectionId, driveId: folderId } } })
    if (!row) throw folderNotFound(folderId)
    return row
  }

  private async folderDto(connectionId: string, folderId: string): Promise<DriveFolder> {
    const folder = folderById(await this.folderRows(connectionId), folderId)
    if (!folder) throw folderNotFound(folderId)
    return folder
  }

  private async editDrive<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call()
    } catch (e) {
      throw driveEditError(e)
    }
  }

  /* ── Helpers (also used by the media proxy and the publish pipeline) ── */

  async requireConnected(workspaceId: string): Promise<DriveConnection> {
    const conn = await this.prisma.driveConnection.findUnique({ where: { workspaceId } })
    if (!conn?.connected) throw driveNotConnected()
    return conn
  }

  /** Credentials for `DriveProvider` calls on behalf of a workspace (throws 409 when the Drive is not connected). */
  async credsFor(workspaceId: string): Promise<DriveCreds> {
    return this.index.creds(await this.requireConnected(workspaceId))
  }

  private async folderRows(connectionId: string): Promise<DriveFolder[]> {
    return depthFirst(await this.prisma.driveFolder.findMany({ where: { connectionId } }))
  }

  /** Refresh token (or, without one, the access token) to revoke on disconnect; null when unreadable. */
  private revocableToken(conn: DriveConnection): string | null {
    try {
      if (conn.refreshTokenEnc) return this.cipher.decrypt(conn.refreshTokenEnc, { table: 'drive_connections', rowId: conn.id, column: 'refresh_token' })
      if (conn.accessTokenEnc) return this.cipher.decrypt(conn.accessTokenEnc, { table: 'drive_connections', rowId: conn.id, column: 'access_token' })
    } catch (e) {
      this.logger.warn(`Drive token of ${conn.id} could not be decrypted for revoke: ${(e as Error).message}`)
    }
    return null
  }
}
