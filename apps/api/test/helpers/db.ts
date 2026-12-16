import type { INestApplication } from '@nestjs/common'
import { ClockService } from '../../src/infra/clock/clock.service.js'
import { TokenCipher } from '../../src/infra/crypto/token-cipher.service.js'
import { PrismaService } from '../../src/infra/prisma/prisma.service.js'
import { seedAll, SEED_NOW } from '../../src/seed/index.js'

/** Truncate every table, seed the canonical dataset at the Figma "now", and drop any clock override. */
export async function resetDb(app: INestApplication) {
  await app.get(ClockService).reset()
  await seedAll(app.get(PrismaService), { cipher: app.get(TokenCipher), now: SEED_NOW })
}

/** Test request context for calling services directly (`TargetTransitionsService` etc.). */
export const ctxFor = (userId: string, workspaceId = 'ws_northwind', role: 'owner' | 'admin' | 'editor' | 'contributor' | 'viewer' = 'owner') => ({
  userId,
  workspaceId,
  role,
  membershipId: `m_${userId}`,
  sessionId: 'test',
  accessAll: true,
  accessAccountIds: [] as string[],
})
