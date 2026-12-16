import { Injectable } from '@nestjs/common'
import { DEFAULT_SANDBOX_SCENARIO, SandboxAccountFlagsSchema, SandboxScenarioSchema, type SandboxAccountFlags, type SandboxScenario } from '@smm/shared'
import { PrismaService } from '../../infra/prisma/prisma.service.js'

type Json = Record<string, unknown>
const asObject = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})

/** Sandbox scenario flags: workspace-level (`workspaces.sandbox`) and per account (`providerMeta.sandbox`). */
@Injectable()
export class SandboxScenarioService {
  constructor(private readonly prisma: PrismaService) {}

  /** Stored scenario merged over the defaults (unknown keys dropped). */
  static parse(raw: unknown): SandboxScenario {
    const r = SandboxScenarioSchema.safeParse({ ...DEFAULT_SANDBOX_SCENARIO, ...asObject(raw) })
    return r.success ? r.data : { ...DEFAULT_SANDBOX_SCENARIO }
  }

  static accountFlags(providerMeta: unknown): SandboxAccountFlags {
    const r = SandboxAccountFlagsSchema.safeParse(asObject(asObject(providerMeta).sandbox))
    return r.success ? r.data : {}
  }

  async get(workspaceId: string): Promise<SandboxScenario> {
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { sandbox: true } })
    return SandboxScenarioService.parse(ws?.sandbox)
  }

  async patch(workspaceId: string, patch: Partial<SandboxScenario>): Promise<SandboxScenario> {
    const next = { ...(await this.get(workspaceId)), ...patch }
    await this.prisma.workspace.update({ where: { id: workspaceId }, data: { sandbox: next } })
    return next
  }

  async getAccountFlags(accountId: string): Promise<SandboxAccountFlags> {
    const acc = await this.prisma.socialAccount.findUnique({ where: { id: accountId }, select: { providerMeta: true } })
    return SandboxScenarioService.accountFlags(acc?.providerMeta)
  }

  async patchAccountFlags(accountId: string, patch: SandboxAccountFlags): Promise<SandboxAccountFlags> {
    const acc = await this.prisma.socialAccount.findUnique({ where: { id: accountId }, select: { providerMeta: true } })
    const meta = asObject(acc?.providerMeta)
    const flags = { ...SandboxScenarioService.accountFlags(meta), ...patch }
    for (const k of Object.keys(flags) as (keyof SandboxAccountFlags)[]) if (flags[k] === undefined || flags[k] === false) delete flags[k]
    await this.prisma.socialAccount.update({ where: { id: accountId }, data: { providerMeta: { ...meta, sandbox: flags } } })
    return flags
  }
}
