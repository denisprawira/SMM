import 'dotenv/config'
import { defineConfig } from 'prisma/config'

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx --conditions=@smm/source src/seed/run.ts' },
  // `prisma generate` must work without a DB (postinstall in CI), so fall back to a placeholder URL.
  datasource: { url: process.env.DATABASE_URL ?? 'postgresql://relay:relay@localhost:5432/relay' },
})
