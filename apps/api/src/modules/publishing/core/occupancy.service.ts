import { Injectable } from '@nestjs/common'
import { addDaysIso, dateInZone, minutesInZone, zonedInstant, type Occupancy, type OccupancyQuery } from '@smm/shared'
import { PrismaService } from '../../../infra/prisma/prisma.service.js'

/**
 * Which times are already taken, per day (create-post spacing note, Calendar). One entry per post per day: the
 * minute of its earliest non-cancelled target that day, in the workspace zone. Deleted posts don't count.
 */
@Injectable()
export class OccupancyService {
  constructor(private readonly prisma: PrismaService) {}

  async get(workspaceId: string, q: OccupancyQuery): Promise<Occupancy> {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { timeZone: true } })
    const tz = ws.timeZone
    const targets = await this.prisma.publishTarget.findMany({
      where: {
        workspaceId,
        status: { not: 'cancelled' },
        scheduledAt: { gte: zonedInstant(q.from, 0, tz), lt: zonedInstant(addDaysIso(q.to, 1), 0, tz) },
        post: { deletedAt: null },
      },
      select: { postId: true, scheduledAt: true },
    })
    const earliest = new Map<string, { date: string; minutes: number }>()
    for (const t of targets) {
      const date = dateInZone(t.scheduledAt!, tz)
      const minutes = minutesInZone(t.scheduledAt!, tz)
      const key = `${t.postId}|${date}`
      const cur = earliest.get(key)
      if (!cur || minutes < cur.minutes) earliest.set(key, { date, minutes })
    }
    const out: Occupancy = {}
    for (const { date, minutes } of earliest.values()) (out[date] ??= []).push(minutes)
    for (const list of Object.values(out)) list.sort((a, b) => a - b)
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
  }
}
