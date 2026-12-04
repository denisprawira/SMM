import { Readable } from 'node:stream'
import { defaultSettings, type Platform, type TargetSettings } from '@smm/shared'
import { CancelledError } from '../../../providers/provider-errors.js'
import type { PublishMedia, PublishResult } from '../../../providers/provider.types.js'
import type { CommitDecision, PipelineContext } from './publisher-kit.js'

/** What a publisher did with its context (unit tests). `log` interleaves commits with the test's own entries. */
export type FakeCalls = {
  log: string[]
  commits: Record<string, unknown>[]
  published: PublishResult[]
  warnings: { step: string; message: string }[]
  progress: [number, number][]
  saved: Record<string, unknown>[]
  opened: { i: number; range?: { start: number; end?: number } }[]
}

export type FakeContextOptions = {
  platform: Platform
  media: PublishMedia[]
  settings?: Partial<TargetSettings>
  caption?: string
  attempt?: number
  committedAt?: Date | null
  state?: Record<string, unknown>
  commitDecision?: CommitDecision
  account?: Partial<PipelineContext['account']>
  now?: Date
  workspaceId?: string
  cancelAfterBytes?: number
}

/** A `PipelineContext` with in-memory side effects; media streams are zero bytes of the requested range. */
export function fakePipelineContext(o: FakeContextOptions): { ctx: PipelineContext; calls: FakeCalls } {
  const calls: FakeCalls = { log: [], commits: [], published: [], warnings: [], progress: [], saved: [], opened: [] }
  const state: Record<string, unknown> = { ...o.state }
  const controller = new AbortController()
  const targetId = 'job_fx_1'
  const settings = { ...defaultSettings(o.platform), ...o.settings, platform: o.platform } as TargetSettings
  const zeros = (i: number, range?: { start: number; end?: number }) => {
    const m = o.media[i]!
    const start = range?.start ?? 0
    const end = Math.min(range?.end ?? m.sizeBytes - 1, m.sizeBytes - 1)
    calls.opened.push({ i, ...(range ? { range } : {}) })
    return Readable.from([Buffer.alloc(Math.max(0, end - start + 1))])
  }
  const ctx: PipelineContext = {
    target: { id: targetId, platform: o.platform, settings, caption: o.caption ?? 'Autumn lookbook reel', attempt: o.attempt ?? 1 },
    account: {
      id: 'acc_fx',
      externalId: 'ext_fx',
      name: 'Northwind Studio',
      accessToken: async () => 'tok_fx',
      meta: {},
      sandbox: {},
      tokenExpiresAt: null,
      profileUrl: 'https://www.tiktok.com/@northwind.studio',
      ...o.account,
    },
    media: o.media,
    openMedia: async (i, range) => zeros(i, range),
    pullUrl: (i) => `https://relay.test/api/media/tok${i}`,
    state,
    saveState: async (patch) => {
      Object.assign(state, patch)
      calls.saved.push(patch)
    },
    onProgress: async (sent, total) => {
      calls.progress.push([sent, total])
      if (o.cancelAfterBytes !== undefined && sent >= o.cancelAfterBytes) throw new CancelledError(targetId)
    },
    signal: controller.signal,
    workspaceId: o.workspaceId ?? 'ws_fx',
    postTitle: 'Autumn lookbook reel',
    committedAt: o.committedAt ?? null,
    commit: async (providerState) => {
      calls.log.push('commit')
      calls.commits.push(providerState ?? {})
      return o.commitDecision ?? 'commit'
    },
    published: async (r) => {
      calls.log.push(`published:${r.externalPostId}`)
      calls.published.push(r)
    },
    warn: async (step, message) => {
      calls.warnings.push({ step, message })
    },
    openFile: async () => Readable.from([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])]),
    checkCancelled: async () => undefined,
    now: () => o.now ?? new Date('2025-11-21T15:40:00.000Z'),
  }
  return { ctx, calls }
}

/** A Drive media entry for tests. */
export const fakeMedia = (m: Partial<PublishMedia> = {}): PublishMedia => ({
  driveFileId: 'f_fx',
  name: 'autumn_lookbook_reel_v3.mp4',
  kind: 'video',
  sizeBytes: 25,
  durationSec: 45,
  mimeType: 'video/mp4',
  ...m,
})
