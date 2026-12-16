import type { PrismaClient } from '../generated/prisma/client.js'
import type { TokenCipher } from '../infra/crypto/token-cipher.service.js'
import { seedAccounts } from './accounts.js'
import { seedAnalytics } from './analytics.js'
import { seedAccountGroups, seedCanonicalAccounts } from './canonical.js'
import type { SeedContext } from './context.js'
import { seedDrafts } from './drafts.js'
import { seedDrive } from './drive.js'
import { seedEngagement } from './engagement.js'
import { seedIdentity } from './identity.js'
import { SEED_NOW } from './lib/time.js'
import { seedPosts } from './posts.js'

export type { SeedContext } from './context.js'
export { SEED_NOW } from './lib/time.js'

/** Empty every application table (keeps `_prisma_migrations`). */
export async function truncateAll(prisma: PrismaClient) {
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename <> '_prisma_migrations'`
  if (rows.length === 0) return
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`)
}

/**
 * Truncate, then seed in dependency order: identity → canonical accounts + groups (foundation) → accounts → drive →
 * posts → analytics → engagement → drafts (DESIGN §9).
 * Used by `prisma db seed` (run.ts), `POST /api/dev/reseed` and the e2e harness.
 */
export async function seedAll(prisma: PrismaClient, opts: { cipher: TokenCipher; now?: Date }) {
  const ctx: SeedContext = { now: opts.now ?? SEED_NOW, cipher: opts.cipher }
  await truncateAll(prisma)
  await seedIdentity(prisma, ctx)
  await seedCanonicalAccounts(prisma, ctx)
  await seedAccountGroups(prisma)
  await seedAccounts(prisma, ctx)
  await seedDrive(prisma, ctx)
  await seedPosts(prisma, ctx)
  await seedAnalytics(prisma, ctx)
  await seedEngagement(prisma, ctx)
  await seedDrafts(prisma, ctx)
}
