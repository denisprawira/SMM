import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { PrismaPg } from '@prisma/adapter-pg'
import { AppConfig } from '../../config/env.js'
import { PrismaClient } from '../../generated/prisma/client.js'

export function createPrismaClient(databaseUrl: string) {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) })
}

/** The one Prisma client of the process (driver adapter `@prisma/adapter-pg`, mandatory in Prisma 7). */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(cfg: AppConfig) {
    super({ adapter: new PrismaPg({ connectionString: cfg.env.DATABASE_URL }) })
  }

  async onModuleInit() {
    await this.$connect()
  }

  async onModuleDestroy() {
    await this.$disconnect()
  }
}

/** Transaction client type (`prisma.$transaction(async (tx) => …)`). */
export type Tx = Parameters<Parameters<PrismaService['$transaction']>[0]>[0]
