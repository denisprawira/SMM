/**
 * e2e global setup — runs once per `vitest run --project e2e`, in the main process.
 *
 * Isolation: every run gets its own Postgres database `relay_test_<pid>_<random>` (created through the
 * TEST_DATABASE_URL maintenance DB, migrated with `prisma migrate deploy`, dropped in teardown) and its own Redis
 * namespace `relay-test-<pid>-<random>` (BullMQ prefix + app key prefix). Up to N agents can run e2e concurrently.
 * Databases left behind by crashed runs (their pid is gone) are dropped on the next run. Never touches the dev DB.
 */
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'dotenv'
import { Redis } from 'ioredis'
import pg from 'pg'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string
    queuePrefix: string
    redisUrl: string
  }
}

const apiDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const DB_RE = /^relay_test_(\d+)_[a-z0-9]+$/

function envValue(key: string, fallback: string) {
  if (process.env[key]) return process.env[key]!
  const file = join(apiDir, '.env')
  const parsed = existsSync(file) ? parse(readFileSync(file)) : {}
  return parsed[key] || fallback
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export default async function setup(project: TestProject) {
  const adminUrl = envValue('TEST_DATABASE_URL', 'postgresql://relay:relay@localhost:5432/relay_test')
  const redisUrl = envValue('REDIS_URL', 'redis://localhost:6379')
  const suffix = `${process.pid}_${randomBytes(4).toString('hex')}`
  const dbName = `relay_test_${suffix}`
  const queuePrefix = `relay-test-${suffix.replace('_', '-')}`
  const dbUrl = new URL(adminUrl)
  dbUrl.pathname = `/${dbName}`
  const devUrl = envValue('DATABASE_URL', '')
  if (devUrl && new URL(devUrl).pathname === dbUrl.pathname) throw new Error('Refusing to run e2e against the dev database')

  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    const { rows } = await admin.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname LIKE 'relay\\_test\\_%'`)
    for (const { datname } of rows) {
      const m = DB_RE.exec(datname)
      if (m && Number(m[1]) !== process.pid && !alive(Number(m[1]))) await admin.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`)
    }
    await admin.query(`CREATE DATABASE "${dbName}"`)
  } finally {
    await admin.end()
  }

  execFileSync(join(apiDir, 'node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: apiDir,
    env: { ...process.env, DATABASE_URL: dbUrl.toString() },
    stdio: 'pipe',
  })

  project.provide('databaseUrl', dbUrl.toString())
  project.provide('queuePrefix', queuePrefix)
  project.provide('redisUrl', redisUrl)

  return async () => {
    const redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 })
    try {
      await redis.connect()
      let cursor = '0'
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', `${queuePrefix}:*`, 'COUNT', 1000)
        cursor = next
        if (keys.length) await redis.del(...keys)
      } while (cursor !== '0')
    } finally {
      redis.disconnect()
    }
    const drop = new pg.Client({ connectionString: adminUrl })
    await drop.connect()
    try {
      await drop.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`)
    } finally {
      await drop.end()
    }
  }
}
