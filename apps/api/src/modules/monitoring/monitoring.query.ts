import { zonedInstant, type Platform, type PublishStatus } from '@smm/shared'
import { resolveMonitoringRange, type MonitoringRange } from '@smm/shared/monitoring'
import { Prisma } from '../../generated/prisma/client.js'

/**
 * SQL-backed port of the monitoring mock's `query()` (DESIGN §5.3 Monitoring).
 *
 * A post's schedule is the earliest `scheduledAt` among its targets (the time the list shows); posts with no
 * scheduled target are "unscheduled drafts". Posts are scoped by range + search, their targets by platform + account
 * ("scoped targets" → status counts), then by status ("matching"). Deleted posts never appear.
 */
export type MonitoringScope = {
  workspaceId: string
  /** Post schedule window `[from, to)`; null = no time bound. */
  from: Date | null
  to: Date | null
  /** Posts without any scheduled target belong to the scope. */
  includeUnscheduled: boolean
  /** Raw search text (trimmed, non-empty) — matched case-insensitively as a substring. */
  q?: string
  platform?: Platform
  accountId?: string
}

/** Range key → instants in the workspace zone. */
export function scopeWindow(range: MonitoringRange, today: string, tz: string): Pick<MonitoringScope, 'from' | 'to' | 'includeUnscheduled'> {
  const r = resolveMonitoringRange(range, today)
  return { from: zonedInstant(r.fromDate, 0, tz), to: zonedInstant(r.toDate, 0, tz), includeUnscheduled: r.includeUnscheduled }
}

/** Escape `%`, `_` and `\` so user input is a literal substring in `ILIKE … ESCAPE '\'` (REVIEW W6-1). */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

/**
 * `timestamp(3)` columns hold UTC wall time; an ISO string cast to `timestamp` keeps that wall time (the `Z` is
 * ignored), so comparisons are exact whatever the session time zone.
 */
const ts = (d: Date) => Prisma.sql`${d.toISOString()}::timestamp`

/** `WITH scoped AS (…)` — one row per scoped target: `id, "postId", status, seq, position`. */
export function scopedCte(s: MonitoringScope): Prisma.Sql {
  const postConds: Prisma.Sql[] = [Prisma.sql`p."workspaceId" = ${s.workspaceId}`, Prisma.sql`p."deletedAt" IS NULL`]
  if (s.from || s.to) {
    const bounds = [s.from ? Prisma.sql`sch.at >= ${ts(s.from)}` : null, s.to ? Prisma.sql`sch.at < ${ts(s.to)}` : null].filter((x): x is Prisma.Sql => x !== null)
    const timed = Prisma.join(bounds, ' AND ')
    postConds.push(s.includeUnscheduled ? Prisma.sql`((${timed}) OR sch.at IS NULL)` : Prisma.sql`(${timed})`)
  } else if (!s.includeUnscheduled) {
    postConds.push(Prisma.sql`sch.at IS NOT NULL`)
  }
  if (s.q) {
    const pattern = `%${escapeLike(s.q)}%`
    postConds.push(Prisma.sql`(p.title ILIKE ${pattern} ESCAPE '\\' OR COALESCE(med.name, '') ILIKE ${pattern} ESCAPE '\\')`)
  }
  const targetConds: Prisma.Sql[] = [Prisma.sql`TRUE`]
  if (s.platform) targetConds.push(Prisma.sql`t.platform::text = ${s.platform}`)
  if (s.accountId) targetConds.push(Prisma.sql`t."accountId" = ${s.accountId}`)

  return Prisma.sql`
    WITH scoped_posts AS (
      SELECT p.id, p.seq
      FROM posts p
      LEFT JOIN LATERAL (SELECT MIN(t0."scheduledAt") AS at FROM publish_targets t0 WHERE t0."postId" = p.id) sch ON TRUE
      LEFT JOIN LATERAL (SELECT m.name FROM post_media m WHERE m."postId" = p.id ORDER BY m.position ASC LIMIT 1) med ON TRUE
      WHERE ${Prisma.join(postConds, ' AND ')}
    ),
    scoped AS (
      SELECT t.id, t."postId", t.status::text AS status, sp.seq, t.position
      FROM publish_targets t
      JOIN scoped_posts sp ON sp.id = t."postId"
      WHERE ${Prisma.join(targetConds, ' AND ')}
    )`
}

/** `matching` = scoped ∩ status. */
export const statusCond = (status?: PublishStatus) => (status ? Prisma.sql`status = ${status}` : Prisma.sql`TRUE`)

export const countsSql = (s: MonitoringScope) => Prisma.sql`${scopedCte(s)} SELECT status, COUNT(*)::int AS n FROM scoped GROUP BY status`

export const totalsSql = (s: MonitoringScope, status?: PublishStatus) =>
  Prisma.sql`${scopedCte(s)} SELECT COUNT(*)::int AS targets, COUNT(DISTINCT "postId")::int AS posts FROM scoped WHERE ${statusCond(status)}`

/** Grouped page: post ids with ≥1 matching target, `seq DESC`. */
export const postPageSql = (s: MonitoringScope, status: PublishStatus | undefined, skip: number, take: number) =>
  Prisma.sql`${scopedCte(s)}
    SELECT "postId" AS id FROM scoped WHERE ${statusCond(status)}
    GROUP BY "postId", seq ORDER BY seq DESC LIMIT ${take} OFFSET ${skip}`

/** Flat page / export: matching targets, posts `seq DESC`, targets `position ASC`. */
export const targetRowsSql = (s: MonitoringScope, status: PublishStatus | undefined, page?: { skip: number; take: number }) =>
  Prisma.sql`${scopedCte(s)}
    SELECT id, "postId" FROM scoped WHERE ${statusCond(status)}
    ORDER BY seq DESC, position ASC${page ? Prisma.sql` LIMIT ${page.take} OFFSET ${page.skip}` : Prisma.empty}`
