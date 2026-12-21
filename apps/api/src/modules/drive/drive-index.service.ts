import { Inject, Injectable, Logger } from '@nestjs/common'
import { DRIVE_ROOT_ID, subtreeIds } from '@smm/shared/drive'
import type { DriveConnection, DriveFile, DriveFolder } from '../../generated/prisma/client.js'
import { ClockService } from '../../infra/clock/clock.service.js'
import { PrismaService } from '../../infra/prisma/prisma.service.js'
import { JOB, QUEUE, QUEUES, type Queues } from '../../infra/queue/queue-names.js'
import { DRIVE_PROVIDER, type DriveCreds, type DriveItem, type DriveProvider } from '../../providers/provider.types.js'
import { TokenService } from '../../providers/token.service.js'
import { formatOf, isMediaMime, kindOfMime, toneFor } from './drive-format.js'

const FOLDER_MIME = 'application/vnd.google-apps.folder'

/** Drive index job payload (`drive-index` queue). `all` = the periodic incremental sync of every connected Drive. */
export type DriveIndexJob =
  | { kind: 'connect'; connectionId: string }
  | { kind: 'subtree'; connectionId: string; folderId: string }
  | { kind: 'changes'; connectionId: string }
  | { kind: 'all' }

type FileData = Omit<DriveFile, 'pk' | 'connectionId' | 'driveId' | 'indexOrder' | 'tone' | 'codecs' | 'thumbnailLink' | 'webViewLink'> & {
  thumbnailLink: string | null
  webViewLink: string | null
}

/** Index columns for a Drive media item (tone/codecs/indexOrder are kept from the stored row when it exists). */
function fileData(item: DriveItem, parent: string): FileData {
  return {
    name: item.name,
    mimeType: item.mimeType,
    kind: kindOfMime(item.mimeType),
    parentDriveId: parent,
    durationSec: item.durationSec ?? null,
    sizeBytes: item.sizeBytes ?? 0n,
    modifiedAt: item.modifiedAt,
    modifiedByName: item.modifiedByName,
    width: item.width ?? 0,
    height: item.height ?? 0,
    format: formatOf(item.mimeType, item.name),
    starred: item.starred,
    sharedWithMe: item.sharedWithMe,
    thumbnailLink: item.thumbnailLink ?? null,
    webViewLink: item.webViewLink ?? null,
    trashed: false,
  }
}

const sameFile = (row: DriveFile, d: FileData) =>
  row.name === d.name &&
  row.mimeType === d.mimeType &&
  row.parentDriveId === d.parentDriveId &&
  (row.durationSec ?? null) === d.durationSec &&
  row.sizeBytes === d.sizeBytes &&
  row.modifiedAt.getTime() === d.modifiedAt.getTime() &&
  row.modifiedByName === d.modifiedByName &&
  row.width === d.width &&
  row.height === d.height &&
  row.starred === d.starred &&
  row.sharedWithMe === d.sharedWithMe &&
  !row.trashed

/**
 * Keeps `drive_folders` / `drive_files` in step with the customer's Drive (DESIGN §6.4): a walk reconciles a subtree,
 * the Changes API applies increments. Rows are only written when something differs, and folder aggregates (`items`,
 * subtree `videos/images/subfolders`) are only recomputed after a change — so the sandbox, whose walk replays the
 * seeded index, never rewrites the seeded figures.
 */
@Injectable()
export class DriveIndexService {
  private readonly logger = new Logger(DriveIndexService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly tokens: TokenService,
    @Inject(DRIVE_PROVIDER) private readonly drive: DriveProvider,
    @Inject(QUEUES) private readonly queues: Queues,
  ) {}

  creds(conn: Pick<DriveConnection, 'id' | 'workspaceId'>): DriveCreds {
    return { workspaceId: conn.workspaceId, connectionId: conn.id, accessToken: () => this.tokens.getDriveAccessToken(conn.id) }
  }

  /** Queue an index job (processed by `DriveIndexProcessor` in worker processes). */
  async enqueue(job: DriveIndexJob) {
    await this.queues[QUEUE.driveIndex].add(JOB.driveIndex, job, { removeOnComplete: true, removeOnFail: 100 })
  }

  async run(job: DriveIndexJob): Promise<number> {
    if (job.kind === 'all') {
      const conns = await this.prisma.driveConnection.findMany({ where: { connected: true }, select: { id: true } })
      let total = 0
      for (const c of conns) {
        try {
          total += await this.syncChanges(c.id)
        } catch (e) {
          this.logger.warn(`Drive incremental sync of ${c.id} failed: ${(e as Error).message}`)
        }
      }
      return total
    }
    if (job.kind === 'connect') return this.fullIndex(job.connectionId)
    if (job.kind === 'subtree') return this.indexSubtree(job.connectionId, job.folderId)
    return this.syncChanges(job.connectionId)
  }

  /** After a connect: walk all of My Drive, refresh the storage split, start the Changes cursor. */
  async fullIndex(connectionId: string): Promise<number> {
    const conn = await this.connected(connectionId)
    if (!conn) return 0
    const changes = await this.indexSubtree(connectionId, DRIVE_ROOT_ID)
    const token = await this.drive.startPageToken(this.creds(conn))
    const about = await this.drive.about(this.creds(conn))
    const split = changes > 0 ? await this.mediaBytes(connectionId) : { videosBytes: conn.videosBytes, imagesBytes: conn.imagesBytes }
    await this.prisma.driveConnection.update({
      where: { id: connectionId },
      data: { changesPageToken: token, lastSyncedAt: this.clock.now(), ...this.storage(about, split) },
    })
    return changes
  }

  /**
   * Walk `rootFolderId` and reconcile the stored subtree with it: insert/update what differs, delete what is gone.
   * Returns the number of changed rows (0 = nothing written).
   */
  async indexSubtree(connectionId: string, rootFolderId: string): Promise<number> {
    const conn = await this.connected(connectionId)
    if (!conn) return 0
    const folders = await this.prisma.driveFolder.findMany({ where: { connectionId } })
    const whole = rootFolderId === DRIVE_ROOT_ID
    const scope = subtreeIds(
      folders.map((f) => ({ id: f.driveId, name: f.name, parentId: f.parentDriveId })),
      rootFolderId,
    )
    // The walked folder itself is never part of the reconciliation (the walk yields what is below it).
    const storedFolders = new Map(folders.filter((f) => f.driveId !== rootFolderId && (whole || scope.has(f.driveId))).map((f) => [f.driveId, f]))
    const files = await this.prisma.driveFile.findMany({ where: { connectionId, trashed: false, ...(whole ? {} : { parentDriveId: { in: [...scope] } }) } })
    const storedFiles = new Map(files.map((f) => [f.driveId, f]))

    const seenFolders = new Set<string>()
    const seenFiles = new Set<string>()
    let changed = 0
    let nextPosition = folders.reduce((m, f) => Math.max(m, f.position), -1) + 1
    let nextOrder = (await this.prisma.driveFile.aggregate({ where: { connectionId }, _max: { indexOrder: true } }))._max.indexOrder ?? -1

    if (whole && !folders.some((f) => f.driveId === DRIVE_ROOT_ID)) {
      await this.prisma.driveFolder.create({ data: { connectionId, driveId: DRIVE_ROOT_ID, name: 'My Drive', parentDriveId: null, items: 0, videos: 0, images: 0, subfolders: 0, position: nextPosition++ } })
      changed++
    }

    for await (const item of this.drive.walk(this.creds(conn), rootFolderId)) {
      const parent = item.parents[0] ?? rootFolderId
      if (item.mimeType === FOLDER_MIME) {
        if (item.id === rootFolderId || seenFolders.has(item.id)) continue
        seenFolders.add(item.id)
        // A folder moved in from outside the walked subtree is already stored: update it in place.
        const row = storedFolders.get(item.id) ?? folders.find((f) => f.driveId === item.id)
        if (!row) {
          await this.prisma.driveFolder.create({ data: { connectionId, driveId: item.id, name: item.name, parentDriveId: parent, items: 0, videos: 0, images: 0, subfolders: 0, position: nextPosition++ } })
          changed++
        } else if (row.name !== item.name || row.parentDriveId !== parent) {
          await this.prisma.driveFolder.update({ where: { pk: row.pk }, data: { name: item.name, parentDriveId: parent } })
          changed++
        }
        continue
      }
      if (!isMediaMime(item.mimeType) || item.trashed || seenFiles.has(item.id)) continue
      seenFiles.add(item.id)
      const data = fileData(item, parent)
      const row = storedFiles.get(item.id) ?? (await this.prisma.driveFile.findUnique({ where: { connectionId_driveId: { connectionId, driveId: item.id } } }))
      if (!row) {
        await this.prisma.driveFile.create({ data: { ...data, connectionId, driveId: item.id, tone: toneFor(item.id), indexOrder: ++nextOrder } })
        changed++
      } else if (!sameFile(row, data)) {
        await this.prisma.driveFile.update({ where: { pk: row.pk }, data })
        changed++
      }
    }

    const goneFiles = [...storedFiles.values()].filter((f) => !seenFiles.has(f.driveId))
    const goneFolders = [...storedFolders.values()].filter((f) => !seenFolders.has(f.driveId))
    if (goneFiles.length) changed += (await this.prisma.driveFile.deleteMany({ where: { pk: { in: goneFiles.map((f) => f.pk) } } })).count
    if (goneFolders.length) changed += (await this.prisma.driveFolder.deleteMany({ where: { pk: { in: goneFolders.map((f) => f.pk) } } })).count

    if (changed > 0) await this.recomputeAggregates(connectionId)
    return changed
  }

  /** Periodic increment (live): Changes API since the stored cursor; a missing cursor means a full index. */
  async syncChanges(connectionId: string): Promise<number> {
    const conn = await this.connected(connectionId)
    if (!conn) return 0
    if (!conn.changesPageToken) return this.fullIndex(connectionId)
    const creds = this.creds(conn)
    const { items, removed, nextPageToken } = await this.drive.changes(creds, conn.changesPageToken)
    const changed = await this.apply(connectionId, items, removed)
    await this.prisma.driveConnection.update({ where: { id: connectionId }, data: { changesPageToken: nextPageToken, lastSyncedAt: this.clock.now() } })
    return changed
  }

  /**
   * Writes changed Drive items (folders and media; parent = first parent) and removes deleted ids, then recomputes the
   * folder aggregates when anything changed. Used by the Changes API sync and right after an edit made in Relay.
   */
  async apply(connectionId: string, items: DriveItem[], removed: string[] = []): Promise<number> {
    let changed = 0
    if (removed.length) {
      changed += (await this.prisma.driveFile.deleteMany({ where: { connectionId, driveId: { in: removed } } })).count
      changed += (await this.prisma.driveFolder.deleteMany({ where: { connectionId, driveId: { in: removed } } })).count
    }
    let nextPosition = ((await this.prisma.driveFolder.aggregate({ where: { connectionId }, _max: { position: true } }))._max.position ?? -1) + 1
    let nextOrder = (await this.prisma.driveFile.aggregate({ where: { connectionId }, _max: { indexOrder: true } }))._max.indexOrder ?? -1
    for (const item of items) {
      const parent = item.parents[0] ?? DRIVE_ROOT_ID
      if (item.mimeType === FOLDER_MIME) {
        const row = await this.prisma.driveFolder.findUnique({ where: { connectionId_driveId: { connectionId, driveId: item.id } } })
        if (!row) await this.prisma.driveFolder.create({ data: { connectionId, driveId: item.id, name: item.name, parentDriveId: parent, items: 0, videos: 0, images: 0, subfolders: 0, position: nextPosition++ } })
        else if (row.name === item.name && row.parentDriveId === parent) continue
        else await this.prisma.driveFolder.update({ where: { pk: row.pk }, data: { name: item.name, parentDriveId: parent } })
        changed++
        continue
      }
      if (!isMediaMime(item.mimeType)) continue
      const data = fileData(item, parent)
      const row = await this.prisma.driveFile.findUnique({ where: { connectionId_driveId: { connectionId, driveId: item.id } } })
      if (!row) await this.prisma.driveFile.create({ data: { ...data, connectionId, driveId: item.id, tone: toneFor(item.id), indexOrder: ++nextOrder } })
      else if (sameFile(row, data)) continue
      else await this.prisma.driveFile.update({ where: { pk: row.pk }, data })
      changed++
    }
    if (changed > 0) await this.recomputeAggregates(connectionId)
    return changed
  }

  /** Storage columns from `about()` (usage/limit) and a videos/images byte split; other = the rest. */
  storage(about: { usageBytes: bigint; limitBytes: bigint }, split: { videosBytes: bigint; imagesBytes: bigint }) {
    const other = about.usageBytes - split.videosBytes - split.imagesBytes
    return { storageUsageBytes: about.usageBytes, storageLimitBytes: about.limitBytes, videosBytes: split.videosBytes, imagesBytes: split.imagesBytes, otherBytes: other > 0n ? other : 0n }
  }

  private async mediaBytes(connectionId: string) {
    const sums = await this.prisma.driveFile.groupBy({ by: ['kind'], where: { connectionId, trashed: false, sharedWithMe: false }, _sum: { sizeBytes: true } })
    const of = (k: 'video' | 'image') => sums.find((s) => s.kind === k)?._sum.sizeBytes ?? 0n
    return { videosBytes: of('video'), imagesBytes: of('image') }
  }

  /** `items` = direct child folders + media; `videos/images/subfolders` = subtree totals. */
  private async recomputeAggregates(connectionId: string) {
    const folders: DriveFolder[] = await this.prisma.driveFolder.findMany({ where: { connectionId } })
    const files = await this.prisma.driveFile.findMany({ where: { connectionId, trashed: false }, select: { parentDriveId: true, kind: true } })
    const tree = folders.map((f) => ({ id: f.driveId, name: f.name, parentId: f.parentDriveId }))
    for (const f of folders) {
      const sub = subtreeIds(tree, f.driveId)
      const inSub = files.filter((x) => sub.has(x.parentDriveId))
      const data = {
        items: folders.filter((c) => c.parentDriveId === f.driveId).length + files.filter((x) => x.parentDriveId === f.driveId).length,
        videos: inSub.filter((x) => x.kind === 'video').length,
        images: inSub.filter((x) => x.kind === 'image').length,
        subfolders: sub.size - 1,
      }
      if (data.items !== f.items || data.videos !== f.videos || data.images !== f.images || data.subfolders !== f.subfolders) {
        await this.prisma.driveFolder.update({ where: { pk: f.pk }, data })
      }
    }
  }

  private async connected(connectionId: string) {
    const conn = await this.prisma.driveConnection.findUnique({ where: { id: connectionId } })
    return conn?.connected ? conn : null
  }
}
