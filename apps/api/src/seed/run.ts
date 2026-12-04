// CLI seed (`pnpm db:seed` → `prisma db seed` → `tsx --conditions=@smm/source src/seed/run.ts`).
import { loadConfig } from '../config/env.js'
import { TokenCipher } from '../infra/crypto/token-cipher.service.js'
import { createPrismaClient } from '../infra/prisma/prisma.service.js'
import { seedAll } from './index.js'

const cfg = loadConfig()
for (const w of cfg.warnings) console.warn(`warning: ${w}`)
const prisma = createPrismaClient(cfg.env.DATABASE_URL)
const now = new Date(cfg.env.CLOCK_NOW)
try {
  await seedAll(prisma, { cipher: TokenCipher.fromKeys(cfg.encryptionKeys), now })
  console.log(`Seeded ${new URL(cfg.env.DATABASE_URL).pathname.slice(1)} at ${now.toISOString()}`)
} finally {
  await prisma.$disconnect()
}
