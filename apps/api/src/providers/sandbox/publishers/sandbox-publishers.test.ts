import { DEFAULT_SANDBOX_SCENARIO, jobError, type SandboxScenario } from '@smm/shared'
import { describe, expect, it } from 'vitest'
import { fakeMedia, fakePipelineContext } from '../../../modules/publishing/pipeline/fake-context.js'
import { toJobError } from '../../../modules/publishing/pipeline/failure.js'
import { CommitLostError } from '../../../modules/publishing/pipeline/publisher-kit.js'
import type { ProviderDeps } from '../../provider.types.js'
import { SandboxFacebookPublisher } from './facebook.sandbox.js'
import { SandboxInstagramPublisher } from './instagram.sandbox.js'
import { SandboxTikTokPublisher } from './tiktok.sandbox.js'
import { SandboxYouTubePublisher } from './youtube.sandbox.js'

const SEED_SCENARIO: SandboxScenario = { ...DEFAULT_SANDBOX_SCENARIO, youtubeQuotaExhaustedUntil: '2025-11-22T08:00:00Z', uploadMbps: 10_000 }
const deps = (scenario: SandboxScenario = SEED_SCENARIO) => ({ scenario: { get: async () => scenario } }) as unknown as ProviderDeps
const NOW = new Date('2025-11-21T15:40:00.000Z')

/** The failure a preflight throws, as the JobError the worker would store. */
async function preflightError(p: { preflight: (c: never) => Promise<void> }, ctx: unknown, platform: 'tiktok' | 'instagram' | 'facebook' | 'youtube') {
  try {
    await p.preflight(ctx as never)
  } catch (e) {
    return toJobError(e, platform).error
  }
  return null
}

describe('sandbox failure rules (DESIGN §6.3) — checked in preflight, before streaming (REVIEW W5-4)', () => {
  it('TikTok: videos over 10 min → the seeded ERR_DURATION_LIMIT (retrying job_8f21c4 fails again)', async () => {
    const { ctx, calls } = fakePipelineContext({ platform: 'tiktok', media: [fakeMedia({ durationSec: 662, sizeBytes: 1_843_000_000 })], now: NOW })
    expect(await preflightError(new SandboxTikTokPublisher(deps()), ctx, 'tiktok')).toEqual(jobError('ERR_DURATION_LIMIT', 'tiktok', { duration: '11:02' }))
    expect(calls.opened).toEqual([])
  })

  it('TikTok: short videos and images pass', async () => {
    const p = new SandboxTikTokPublisher(deps())
    expect(await preflightError(p, fakePipelineContext({ platform: 'tiktok', media: [fakeMedia()], now: NOW }).ctx, 'tiktok')).toBeNull()
    expect(await preflightError(p, fakePipelineContext({ platform: 'tiktok', media: [fakeMedia({ kind: 'image', mimeType: 'image/jpeg' })], now: NOW }).ctx, 'tiktok')).toBeNull()
  })

  it('YouTube: quota exhausted until the scenario time (seed 2025-11-22T08:00Z = 12:00 AM PT), then fine', async () => {
    const p = new SandboxYouTubePublisher(deps())
    const media = [fakeMedia({ durationSec: 1120 })]
    expect(await preflightError(p, fakePipelineContext({ platform: 'youtube', media, now: NOW }).ctx, 'youtube')).toEqual(jobError('ERR_QUOTA_EXCEEDED', 'youtube'))
    expect(await preflightError(p, fakePipelineContext({ platform: 'youtube', media, now: new Date('2025-11-22T07:59:59Z') }).ctx, 'youtube')).toEqual(jobError('ERR_QUOTA_EXCEEDED', 'youtube'))
    expect(await preflightError(p, fakePipelineContext({ platform: 'youtube', media, now: new Date('2025-11-22T08:00:00Z') }).ctx, 'youtube')).toBeNull()
    expect(await preflightError(new SandboxYouTubePublisher(deps({ ...SEED_SCENARIO, youtubeQuotaExhaustedUntil: null })), fakePipelineContext({ platform: 'youtube', media, now: NOW }).ctx, 'youtube')).toBeNull()
  })

  it('YouTube: images → ERR_UNSUPPORTED_MEDIA', async () => {
    const media = [fakeMedia({ kind: 'image', name: 'flatlay_knitwear.jpg' })]
    expect(await preflightError(new SandboxYouTubePublisher(deps()), fakePipelineContext({ platform: 'youtube', media, now: new Date('2025-11-23T00:00:00Z') }).ctx, 'youtube')).toEqual(
      jobError('ERR_UNSUPPORTED_MEDIA', 'youtube', { file: 'flatlay_knitwear.jpg' }),
    )
  })

  it('Facebook: permissionRevoked → the seeded ERR_PERMISSION_REVOKED until the account is reconnected', async () => {
    const p = new SandboxFacebookPublisher(deps())
    const revoked = fakePipelineContext({ platform: 'facebook', media: [fakeMedia()], account: { sandbox: { permissionRevoked: true } }, now: NOW }).ctx
    expect(await preflightError(p, revoked, 'facebook')).toEqual(jobError('ERR_PERMISSION_REVOKED', 'facebook', { page: 'Northwind Studio' }))
    expect(await preflightError(p, fakePipelineContext({ platform: 'facebook', media: [fakeMedia()], now: NOW }).ctx, 'facebook')).toBeNull()
  })

  it('Instagram: Reels over 15 min → ERR_DURATION_LIMIT; an expired token → ERR_TOKEN_EXPIRED; expiring soon is fine', async () => {
    const p = new SandboxInstagramPublisher(deps())
    expect(await preflightError(p, fakePipelineContext({ platform: 'instagram', media: [fakeMedia({ durationSec: 1120 })], now: NOW }).ctx, 'instagram')).toEqual(
      jobError('ERR_DURATION_LIMIT', 'instagram', { duration: '18:40', limitMin: 15 }),
    )
    const expired = fakePipelineContext({ platform: 'instagram', media: [fakeMedia()], account: { tokenExpiresAt: new Date('2025-11-18T17:00:00Z') }, now: NOW }).ctx
    expect(await preflightError(p, expired, 'instagram')).toEqual(jobError('ERR_TOKEN_EXPIRED', 'instagram', { account: 'Northwind Studio' }))
    const soon = fakePipelineContext({ platform: 'instagram', media: [fakeMedia()], account: { tokenExpiresAt: new Date('2025-11-23T15:40:00Z') }, now: NOW }).ctx
    expect(await preflightError(p, soon, 'instagram')).toBeNull()
  })
})

describe('sandbox publish()', () => {
  it('streams every byte with progress, commits, then reports sbx_<target> with the profile URL', async () => {
    const { ctx, calls } = fakePipelineContext({ platform: 'tiktok', media: [fakeMedia({ sizeBytes: 3000 })], now: NOW })
    const r = await new SandboxTikTokPublisher(deps()).publish(ctx)
    expect(r).toEqual({ externalPostId: 'sbx_job_fx_1', externalUrl: 'https://www.tiktok.com/@northwind.studio' })
    expect(calls.progress.at(-1)).toEqual([3000, 3000])
    expect(calls.log).toEqual(['commit', 'published:sbx_job_fx_1'])
  })

  it('past the commit point it only confirms (no second stream, no second commit)', async () => {
    const { ctx, calls } = fakePipelineContext({ platform: 'instagram', media: [fakeMedia()], committedAt: NOW, now: NOW })
    expect(await new SandboxInstagramPublisher(deps()).publish(ctx)).toMatchObject({ externalPostId: 'sbx_job_fx_1' })
    expect(calls.opened).toEqual([])
    expect(calls.commits).toEqual([])
  })

  it('a lost commit (cancelled / deleted / superseded) stops without publishing', async () => {
    const { ctx, calls } = fakePipelineContext({ platform: 'facebook', media: [fakeMedia()], commitDecision: 'lost', now: NOW })
    await expect(new SandboxFacebookPublisher(deps()).publish(ctx)).rejects.toBeInstanceOf(CommitLostError)
    expect(calls.published).toEqual([])
  })

  it('a cancel during streaming propagates CancelledError', async () => {
    const { ctx, calls } = fakePipelineContext({ platform: 'youtube', media: [fakeMedia({ sizeBytes: 300_000 })], cancelAfterBytes: 1, now: new Date('2025-11-23T00:00:00Z') })
    await expect(new SandboxYouTubePublisher(deps()).publish(ctx)).rejects.toMatchObject({ name: 'CancelledError' })
    expect(calls.commits).toEqual([])
  })
})
