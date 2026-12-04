import type { INestApplication } from '@nestjs/common'
import { setTimeout as sleep } from 'node:timers/promises'
import type { PublishStatus } from '@smm/shared'
import { QUEUES, type Queues } from '../../src/infra/queue/queue.module.js'
import { publishQueueName } from '../../src/infra/queue/queue-names.js'
import { PrismaService } from '../../src/infra/prisma/prisma.service.js'
import { SandboxScenarioService } from '../../src/providers/sandbox/scenario.js'

/** Empty every queue of this run (prefix is per run, so other agents' queues are untouched). */
export async function obliterateQueues(app: INestApplication) {
  const queues = app.get<Queues>(QUEUES)
  for (const q of Object.values(queues)) await q.obliterate({ force: true })
}

/** Poll the DB until the target reaches `status` (pipeline tests). */
export async function waitForTarget(app: INestApplication, targetId: string, status: PublishStatus | PublishStatus[], timeoutMs = 10_000) {
  const want = Array.isArray(status) ? status : [status]
  const prisma = app.get(PrismaService)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const t = await prisma.publishTarget.findUnique({ where: { id: targetId } })
    if (t && want.includes(t.status)) return t
    if (Date.now() > deadline) throw new Error(`Target ${targetId} is ${t?.status ?? 'missing'}, expected ${want.join('|')} within ${timeoutMs} ms`)
    await sleep(100)
  }
}

/** The armed BullMQ job of a target, if any. */
export async function armedJob(app: INestApplication, target: { platform: string; queueJobId: string | null }) {
  if (!target.queueJobId) return null
  const queues = app.get<Queues>(QUEUES)
  return (await queues[publishQueueName(target.platform as 'tiktok')].getJob(target.queueJobId)) ?? null
}

/** Sandbox uploads in tests stream at 10 000 Mbps (DESIGN §11). */
export async function fastUploads(app: INestApplication, workspaceId = 'ws_northwind') {
  await app.get(SandboxScenarioService).patch(workspaceId, { uploadMbps: 10_000 })
}
