import { canBeStory, imagePublishIssue, PLATFORM_LIMITS, type InstagramSettings } from '@smm/shared'
import { formatOfMime } from '../../../modules/publishing/pipeline/live-http.js'
import { clip, CommitLostError, coverOffsetMs, pipelineContext, pollUntil, unconfirmedError, type PipelineContext } from '../../../modules/publishing/pipeline/publisher-kit.js'
import { ProviderError } from '../../provider-errors.js'
import type { AccountCreds, ProviderDeps, PublishContext, PublisherProvider, PublishResult } from '../../provider.types.js'
import { GraphClient, graphDelete } from './publisher-graph.live.js'

type IgState = { attempt: number; containerId: string; uploaded: boolean }
type ContainerStatus = 'IN_PROGRESS' | 'FINISHED' | 'PUBLISHED' | 'ERROR' | 'EXPIRED' | string

/**
 * Instagram Graph API content publishing (DESIGN §6.4, REVIEW W5-1/W5-2).
 *
 * - Reel / Story (`publishAs`): container `POST /{ig-user}/media { media_type: REELS | STORIES, upload_type: resumable }` → the Drive bytes are
 *   streamed to `rupload.facebook.com/ig-api-upload/{ver}/{container}` → poll `status_code` until `FINISHED`.
 * - Image / carousel: Instagram pulls the signed `/api/media/:token` URLs (`image_url`, child containers).
 * - `media_publish { creation_id }` is the irreversible call (commit point). A container is published at most once,
 *   so a run past the commit point checks the container: `FINISHED` → publish it now, `PUBLISHED` → find the media,
 *   `ERROR`/`EXPIRED` → it did not go out.
 * - Best effort afterwards: permalink, `comment_enabled=false`. `hideLikes` has no public API (not applied).
 * The 24-hour publishing limit (`content_publishing_limit`) is checked in preflight.
 */
export class InstagramLivePublisher implements PublisherProvider {
  readonly platform = 'instagram' as const
  protected pollIntervalMs = 5_000
  protected pollTimeoutMs = 10 * 60_000

  constructor(protected readonly deps: ProviderDeps) {}

  /** `DELETE /{ig-media-id}` (needs `instagram_manage_contents`). */
  deletePost(account: AccountCreds, externalPostId: string): Promise<void> {
    return graphDelete(this.deps, account, externalPostId)
  }

  async preflight(raw: PublishContext): Promise<void> {
    const ctx = pipelineContext(raw)
    const images = ctx.media.filter((m) => m.kind === 'image')
    const videos = ctx.media.length - images.length
    if (videos > 1 || (videos === 1 && images.length > 0) || images.length > PLATFORM_LIMITS.instagramCarouselMax)
      throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: `${ctx.media.length} files` })
    for (const m of images) {
      if (imagePublishIssue({ kind: 'image', format: formatOfMime(m.mimeType), sizeMb: m.sizeBytes / 1e6 }, 'instagram')) throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: m.name })
    }
    const video = ctx.media[0]
    if (videos === 1 && video && (ctx.target.settings as InstagramSettings).publishAs === 'story' && !canBeStory(video))
      throw new ProviderError('ERR_UNSUPPORTED_MEDIA', false, { file: video.name })
    const limit = await this.graph(ctx).get<{ data?: { quota_usage?: number; config?: { quota_total?: number } }[] }>(`${this.igUser(ctx)}/content_publishing_limit`, { fields: 'quota_usage,config' })
    const row = limit.data?.[0]
    if (row?.config?.quota_total && (row.quota_usage ?? 0) >= row.config.quota_total)
      throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: `Instagram’s 24-hour publishing limit (${row.config.quota_total} posts) is reached` })
  }

  async publish(raw: PublishContext): Promise<PublishResult> {
    const ctx = pipelineContext(raw)
    const g = this.graph(ctx)
    const saved = stateOf(ctx)
    if (ctx.committedAt) return this.resume(ctx, g, saved?.containerId)

    let containerId = saved?.uploaded ? saved.containerId : undefined
    if (containerId && !['FINISHED', 'IN_PROGRESS'].includes(await this.status(g, containerId))) containerId = undefined
    if (!containerId) containerId = await this.createContainer(ctx, g)
    await this.waitFinished(ctx, g, containerId)

    const d = await ctx.commit({ igContainerId: containerId })
    if (d === 'lost') throw new CommitLostError(ctx.target.id)
    return this.publishContainer(ctx, g, containerId)
  }

  /* ── Containers ─────────────────────────────────────────────────── */

  private async createContainer(ctx: PipelineContext, g: GraphClient): Promise<string> {
    const s = ctx.target.settings as InstagramSettings
    const ig = this.igUser(ctx)
    const caption = clip(ctx.target.caption, 2200)
    const save = (containerId: string, uploaded: boolean) => ctx.saveState({ ig: { attempt: ctx.target.attempt, containerId, uploaded } satisfies IgState })
    const m = ctx.media[0]!

    if (m.kind === 'video') {
      // Stories take no caption, cover or feed option.
      const { id } = await g.post<{ id?: string }>(
        `${ig}/media`,
        s.publishAs === 'story'
          ? { media_type: 'STORIES', upload_type: 'resumable' }
          : { media_type: 'REELS', upload_type: 'resumable', caption, share_to_feed: s.shareToFeed, thumb_offset: coverOffsetMs(m, s.coverFrame) },
      )
      if (!id) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, 'Instagram returned no container id')
      await save(id, false)
      await g.rupload(`https://rupload.facebook.com/ig-api-upload/${g.version}/${id}`, m.sizeBytes)
      await save(id, true)
      return id
    }

    let id: string | undefined
    if (ctx.media.length === 1) {
      ;({ id } = await g.post<{ id?: string }>(`${ig}/media`, { image_url: ctx.pullUrl(0), caption }))
    } else {
      const children: string[] = []
      for (let i = 0; i < ctx.media.length; i++) {
        const child = await g.post<{ id?: string }>(`${ig}/media`, { image_url: ctx.pullUrl(i), is_carousel_item: true })
        if (!child.id) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, 'Instagram returned no carousel item id')
        children.push(child.id)
      }
      ;({ id } = await g.post<{ id?: string }>(`${ig}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption }))
    }
    if (!id) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, 'Instagram returned no container id')
    await save(id, true)
    await ctx.onProgress(1, 1)
    return id
  }

  private async status(g: GraphClient, containerId: string): Promise<ContainerStatus> {
    const st = await g.get<{ status_code?: string }>(containerId, { fields: 'status_code,status' })
    return st.status_code ?? 'IN_PROGRESS'
  }

  private async waitFinished(ctx: PipelineContext, g: GraphClient, containerId: string): Promise<void> {
    await pollUntil(
      async () => {
        const st = await g.get<{ status_code?: string; status?: string }>(containerId, { fields: 'status_code,status' })
        if (st.status_code === 'FINISHED' || st.status_code === 'PUBLISHED') return true
        if (st.status_code === 'ERROR') throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: st.status || 'Instagram could not process the media' })
        if (st.status_code === 'EXPIRED') {
          await ctx.saveState({ ig: null })
          throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, 'The Instagram container expired before publishing')
        }
        return undefined
      },
      { intervalMs: this.pollIntervalMs, timeoutMs: this.pollTimeoutMs, signal: ctx.signal, what: 'Instagram to process the media' },
    )
  }

  /* ── Publish ────────────────────────────────────────────────────── */

  private async publishContainer(ctx: PipelineContext, g: GraphClient, containerId: string): Promise<PublishResult> {
    const { id } = await g.post<{ id?: string }>(`${this.igUser(ctx)}/media_publish`, { creation_id: containerId })
    if (!id) throw unconfirmedError('instagram', 'Instagram accepted the post without returning its id')
    return this.after(ctx, g, id)
  }

  /** Past the commit point: never call `media_publish` for a container that may already be live. */
  private async resume(ctx: PipelineContext, g: GraphClient, containerId: string | undefined): Promise<PublishResult> {
    if (!containerId) throw unconfirmedError('instagram', 'the Instagram container id was not saved')
    const st = await this.status(g, containerId)
    if (st === 'FINISHED') return this.publishContainer(ctx, g, containerId) // never published (one publish per container)
    if (st === 'IN_PROGRESS') {
      await this.waitFinished(ctx, g, containerId)
      return this.publishContainer(ctx, g, containerId)
    }
    if (st === 'PUBLISHED') return this.after(ctx, g, (await this.findMedia(ctx, g)) ?? `container_${containerId}`)
    throw new ProviderError('ERR_PLATFORM_REJECTED', false, { reason: `the Instagram container is ${st.toLowerCase()}` })
  }

  /** The newest media whose caption matches (the container → media link is not exposed by the API). */
  private async findMedia(ctx: PipelineContext, g: GraphClient): Promise<string | null> {
    const list = await g.get<{ data?: { id: string; caption?: string }[] }>(`${this.igUser(ctx)}/media`, { fields: 'id,caption,timestamp', limit: 10 }).catch(() => ({ data: [] }))
    const caption = clip(ctx.target.caption, 2200)
    return list.data?.find((m) => (m.caption ?? '') === caption)?.id ?? null
  }

  private async after(ctx: PipelineContext, g: GraphClient, mediaId: string): Promise<PublishResult> {
    let result: PublishResult = { externalPostId: mediaId }
    await ctx.published(result)
    try {
      const { permalink } = await g.get<{ permalink?: string }>(mediaId, { fields: 'permalink' })
      if (permalink) {
        result = { externalPostId: mediaId, externalUrl: permalink }
        await ctx.published(result)
      }
    } catch (e) {
      await ctx.warn('permalink', (e as Error).message).catch(() => undefined)
    }
    const s = ctx.target.settings as InstagramSettings
    if (!s.allowComments && s.publishAs !== 'story' && !mediaId.startsWith('container_')) {
      await g.post(mediaId, { comment_enabled: false }).catch((e: unknown) => ctx.warn('comments', (e as Error).message).catch(() => undefined))
    }
    return result
  }

  private graph(ctx: PipelineContext) {
    return new GraphClient(this.deps, ctx)
  }

  private igUser(ctx: PipelineContext) {
    const id = ctx.account.externalId || (typeof ctx.account.meta.igUserId === 'string' ? ctx.account.meta.igUserId : '')
    if (!id) throw new ProviderError('ERR_TOKEN_EXPIRED', false, { account: ctx.account.name }, undefined, 'The Instagram account has no platform id')
    return id
  }
}

function stateOf(ctx: PipelineContext): IgState | null {
  const s = ctx.state.ig as Partial<IgState> | null | undefined
  if (!s || typeof s.containerId !== 'string' || s.attempt !== ctx.target.attempt) return null
  return { attempt: s.attempt, containerId: s.containerId, uploaded: !!s.uploaded }
}
