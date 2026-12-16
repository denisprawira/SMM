import 'reflect-metadata'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { AppModule } from '../../src/app.module.js'
import { configureApp } from '../../src/bootstrap.js'
import { ClockService } from '../../src/infra/clock/clock.service.js'
import { TokenCipher } from '../../src/infra/crypto/token-cipher.service.js'
import { PrismaService } from '../../src/infra/prisma/prisma.service.js'
import { anonClient, login, type TestClient } from './auth.js'
import { resetDb } from './db.js'
import { obliterateQueues } from './queues.js'

export type E2E = {
  app: INestApplication
  prisma: PrismaService
  clock: ClockService
  cipher: TokenCipher
  /** Unauthenticated client (still sends the allowed Origin on mutations). */
  anon: TestClient
  /** Logged-in client via `POST /api/auth/dev-login` (default `usr_maya`). */
  login: (userId?: string) => Promise<TestClient>
  /** Truncate + seed + reset the clock + empty the queues. */
  reset: () => Promise<void>
  /** Resolve any provider (`e2e.get(TargetTransitionsService)`). */
  get: INestApplication['get']
  close: () => Promise<void>
}

/** Build the full Nest app exactly like `main.ts` (same AppModule, same HTTP stack). */
export async function createTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
  const app = moduleRef.createNestApplication({ logger: false })
  configureApp(app)
  await app.init()
  return app
}

/**
 * Per-file bootstrap: `const e2e = await bootE2E()` in `beforeAll`, `await e2e.close()` in `afterAll`.
 * Seeds the database (this run's own DB, see global-setup.ts) and empties this run's queues.
 */
export async function bootE2E(): Promise<E2E> {
  const app = await createTestApp()
  const e2e: E2E = {
    app,
    prisma: app.get(PrismaService),
    clock: app.get(ClockService),
    cipher: app.get(TokenCipher),
    anon: anonClient(app),
    login: (userId = 'usr_maya') => login(app, userId),
    reset: async () => {
      await resetDb(app)
      await obliterateQueues(app)
    },
    get: app.get.bind(app) as INestApplication['get'],
    close: () => app.close(),
  }
  await e2e.reset()
  return e2e
}
