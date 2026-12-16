import { Injectable, Logger } from '@nestjs/common'
import { SANDBOX_SLACK_CHANNELS, type SlackChannel } from '@smm/shared/settings'
import { AppError } from '../../common/app-errors.js'
import { AppConfig } from '../../config/env.js'
import { http } from '../../providers/live/http.js'

type SlackConversation = { name: string; is_archived?: boolean; num_members?: number; purpose?: { value?: string }; topic?: { value?: string } }
type SlackListResponse = { ok: boolean; error?: string; channels?: SlackConversation[]; response_metadata?: { next_cursor?: string } }

const CACHE_MS = 5 * 60_000
const MAX_PAGES = 5

/**
 * Slack channels notifications can post to (#60). Sandbox: the 4 seed channels. Live: `conversations.list` with
 * `SLACK_BOT_TOKEN` (public channels the bot can see; cached 5 min). Live without a token: no channels.
 */
@Injectable()
export class SlackChannelsService {
  private readonly logger = new Logger(SlackChannelsService.name)
  private cache: { at: number; channels: SlackChannel[] } | null = null

  constructor(private readonly cfg: AppConfig) {}

  async list(): Promise<SlackChannel[]> {
    if (this.cfg.isSandbox) return SANDBOX_SLACK_CHANNELS.map((c) => ({ ...c }))
    const token = this.cfg.env.SLACK_BOT_TOKEN
    if (!token) return []
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.channels
    const channels = await this.fetchLive(token)
    this.cache = { at: Date.now(), channels }
    return channels
  }

  /** True when `channel` is one notifications may post to (live without a bot token: any well-formed name). */
  async isAllowed(channel: string): Promise<boolean> {
    if (!this.cfg.isSandbox && !this.cfg.env.SLACK_BOT_TOKEN) return true
    return (await this.list()).some((c) => c.value === channel)
  }

  private async fetchLive(token: string): Promise<SlackChannel[]> {
    const out: SlackChannel[] = []
    let cursor = ''
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const url = new URL('https://slack.com/api/conversations.list')
        url.searchParams.set('types', 'public_channel')
        url.searchParams.set('exclude_archived', 'true')
        url.searchParams.set('limit', '200')
        if (cursor) url.searchParams.set('cursor', cursor)
        const res = await http(url.toString(), { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 10_000, retries: 1 })
        const body = (await res.json()) as SlackListResponse
        if (!body.ok) throw new Error(body.error ?? 'slack_error')
        for (const c of body.channels ?? []) {
          if (c.is_archived) continue
          const about = c.purpose?.value?.trim() || c.topic?.value?.trim() || 'Channel'
          out.push({ value: `#${c.name}`, description: `${about} · ${c.num_members ?? 0} members` })
        }
        cursor = body.response_metadata?.next_cursor ?? ''
        if (!cursor) break
      }
    } catch (e) {
      this.logger.warn(`Slack conversations.list failed: ${(e as Error).message}`)
      throw AppError.of('PROVIDER_UNAVAILABLE', 'Couldn’t load your Slack channels. Try again in a moment.', { platform: 'slack' })
    }
    return out
  }
}
