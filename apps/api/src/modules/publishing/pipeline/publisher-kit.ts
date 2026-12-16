import type { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { PLATFORM_LABEL, type Platform } from '@smm/shared'
import { CancelledError, ProviderError } from '../../../providers/provider-errors.js'
import type { PublishContext, PublishMedia, PublishResult } from '../../../providers/provider.types.js'

/**
 * What the publish worker hands to a `PublisherProvider` on top of the foundation `PublishContext` (DESIGN §6.1,
 * §7.5, REVIEW W5-1/W5-2). Publishers read it through `pipelineContext(ctx)`, which fills safe defaults for callers
 * that pass a bare `PublishContext` (unit tests).
 */
export type CommitDecision = 'commit' | 'resume' | 'lost'

export interface PipelineContext extends PublishContext {
  workspaceId: string
  /** Post title (YouTube title fallback, TikTok photo title). */
  postTitle: string
  /**
   * Set when an earlier run of this attempt already passed the commit point. The platform may already have the post:
   * poll its status with the ids in `state`, never repeat the irreversible call.
   */
  committedAt: Date | null
  /**
   * Call right before the irreversible provider call, passing the provider ids needed to poll later (`publishId`,
   * `containerId`, `videoId`, `sessionUri`…). `'lost'` → throw `CommitLostError` (cancelled, deleted, superseded);
   * `'resume'` → an earlier run committed: poll instead of calling again.
   */
  commit(providerState?: Record<string, unknown>): Promise<CommitDecision>
  /** The platform returned its id: persist it at once (before any best-effort extra). Idempotent. */
  published(result: PublishResult): Promise<void>
  /** A best-effort post-publish step failed (thumbnail, playlist, comment toggle): event `warning`, target stays published. */
  warn(step: string, message: string): Promise<void>
  /** Stream any Drive file of the workspace (YouTube custom thumbnail). */
  openFile(driveFileId: string, range?: { start: number; end?: number }): Promise<Readable>
  /** Throws `CancelledError` when the run was cancelled. */
  checkCancelled(): Promise<void>
  /** Server clock (sandbox clock in sandbox mode). */
  now(): Date
}

/** `commitPoint` said the run no longer owns the target: stop without writing anything. */
export class CommitLostError extends CancelledError {
  constructor(targetId: string) {
    super(targetId)
    this.name = 'CommitLostError'
  }
}

/** The pipeline context of a publish call (defaults for a bare `PublishContext`). */
export function pipelineContext(ctx: PublishContext): PipelineContext {
  if (typeof (ctx as Partial<PipelineContext>).commit === 'function') return ctx as PipelineContext
  const defaults: Omit<PipelineContext, keyof PublishContext> = {
    workspaceId: '',
    postTitle: ctx.target.caption,
    committedAt: null,
    commit: async () => 'commit',
    published: async () => {},
    warn: async () => {},
    openFile: async (driveFileId) => {
      throw new ProviderError('ERR_FILE_MISSING', false, { file: driveFileId })
    },
    checkCancelled: async () => {
      if (ctx.signal.aborted) throw new CancelledError(ctx.target.id)
    },
    now: () => new Date(),
  }
  return Object.assign(defaults, ctx)
}

/** Total bytes of the post's media. */
export const totalBytes = (ctx: Pick<PublishContext, 'media'>) => ctx.media.reduce((s, m) => s + m.sizeBytes, 0)

/**
 * Wraps a Drive stream so every chunk reports `onProgress(base + sent, total)` (which throws `CancelledError` once
 * the target was cancelled). Optionally paces the stream to `bytesPerSec` (sandbox upload speed). The source stream is
 * destroyed when iteration stops early.
 */
export async function* countedChunks(
  stream: Readable,
  ctx: Pick<PublishContext, 'onProgress' | 'signal'>,
  o: { base?: number; total: number; bytesPerSec?: number; startedAt?: number },
): AsyncGenerator<Uint8Array> {
  const base = o.base ?? 0
  const startedAt = o.startedAt ?? Date.now()
  let sent = 0
  try {
    for await (const chunk of stream as AsyncIterable<Buffer | string>) {
      if (ctx.signal.aborted) throw ctx.signal.reason ?? new Error('aborted')
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      sent += bytes.length
      if (o.bytesPerSec) {
        const ahead = ((base + sent) / o.bytesPerSec) * 1000 - (Date.now() - startedAt)
        if (ahead > 15) await sleep(ahead, undefined, { signal: ctx.signal })
      }
      await ctx.onProgress(base + sent, o.total)
      yield bytes
    }
  } finally {
    stream.destroy()
  }
}

/** Drains `countedChunks` (sandbox: the "platform" discards the bytes). Returns the bytes read. */
export async function drain(chunks: AsyncIterable<Uint8Array>): Promise<number> {
  let n = 0
  for await (const c of chunks) n += c.length
  return n
}

/** Reads a byte range of a Drive stream into memory (multipart uploads that need a sized part; never disk). */
export async function readAll(chunks: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const c of chunks) parts.push(Buffer.from(c))
  return Buffer.concat(parts)
}

/**
 * Polls `fn` until it returns a value (not `undefined`). On timeout it throws a *retryable* ProviderError: the caller
 * does not know the outcome, so the run is retried (and, past the commit point, resumes polling).
 */
export async function pollUntil<T>(fn: () => Promise<T | undefined>, o: { intervalMs: number; timeoutMs: number; signal: AbortSignal; what: string }): Promise<T> {
  const deadline = Date.now() + o.timeoutMs
  for (;;) {
    const v = await fn()
    if (v !== undefined) return v
    if (Date.now() + o.intervalMs > deadline) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, `Timed out waiting for ${o.what}`)
    await sleep(o.intervalMs, undefined, { signal: o.signal })
  }
}

/**
 * Byte ranges for a chunked upload: `[start, end]` inclusive. The last chunk absorbs a remainder smaller than
 * `chunkSize` when `mergeRemainder` is set (TikTok: `total_chunk_count = floor(size / chunk_size)`).
 */
export function chunkRanges(size: number, chunkSize: number, mergeRemainder = false): { start: number; end: number }[] {
  if (size <= 0) return []
  const count = mergeRemainder ? Math.max(1, Math.floor(size / chunkSize)) : Math.ceil(size / chunkSize)
  const out: { start: number; end: number }[] = []
  for (let i = 0; i < count; i++) {
    const start = i * chunkSize
    const end = i === count - 1 ? size - 1 : start + chunkSize - 1
    out.push({ start, end })
  }
  return out
}

/** Truncates to `max` characters (platform title/caption limits). */
export const clip = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max))

/** create-post offers 6 evenly spaced cover frames (`coverFrame` 0–5, `frameTones()` in the web model). */
export const COVER_FRAME_COUNT = 6

/** Cover frame index → offset into the video in ms (TikTok `video_cover_timestamp_ms`, Instagram `thumb_offset`). */
export function coverOffsetMs(m: Pick<PublishMedia, 'durationSec'> | undefined, frame: number): number {
  const i = Math.min(Math.max(Math.trunc(frame) || 0, 0), COVER_FRAME_COUNT - 1)
  return Math.round(((m?.durationSec ?? 0) * 1000 * i) / COVER_FRAME_COUNT)
}

/**
 * A resumed run (past the commit point) that cannot tell whether the platform has the post. Non-retryable, so the
 * target fails with copy that tells the user to check the account first, instead of risking a duplicate.
 */
export function unconfirmedError(platform: Platform, why: string): ProviderError {
  return new ProviderError(
    'ERR_PLATFORM_REJECTED',
    false,
    { reason: `${why}. The post may already be live — check the ${PLATFORM_LABEL[platform]} account before retrying` },
    undefined,
    `Unconfirmed ${platform} publish: ${why}`,
  )
}

/** The Drive byte range `[start, end]` of media `i`, reporting progress against the whole upload. */
export async function rangeChunks(ctx: PublishContext, i: number, range: { start: number; end: number }, progress: { base: number; total: number }) {
  return countedChunks(await ctx.openMedia(i, range), ctx, { base: progress.base, total: progress.total })
}

/** Image bytes → MIME type by magic number (Drive streams carry no type; YouTube thumbnails need one). */
export function sniffImageType(b: Buffer): string {
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) return 'image/png'
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return 'image/jpeg'
}
