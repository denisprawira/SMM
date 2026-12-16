import type { Readable } from 'node:stream'
import type { MediaKind, Platform, SandboxAccountFlags, TargetSettings } from '@smm/shared'
import type { Redis } from 'ioredis'
import type { AppConfig } from '../config/env.js'
import type { ClockService } from '../infra/clock/clock.service.js'
import type { TokenCipher } from '../infra/crypto/token-cipher.service.js'
import type { PrismaService } from '../infra/prisma/prisma.service.js'
import type { Queues } from '../infra/queue/queue.module.js'
import type { SandboxScenarioService } from './sandbox/scenario.js'

/* ── OAuth ─────────────────────────────────────────────────────────── */

export type AccountType = 'Business' | 'Creator' | 'Page' | 'Channel' | 'Brand channel'

export type TokenSet = { accessToken: string; refreshToken?: string; expiresAt?: Date; scopes: string[] }

export type ProviderProfile = {
  externalId: string
  name: string
  handle: string
  initials: string
  accountType: AccountType
  audienceCount: number | null
  profileUrl: string
  meta?: Record<string, unknown>
}

export type OAuthProviderId = 'google-signin' | 'google-drive' | 'tiktok' | 'meta' | 'youtube'
/** Providers in the registry (Google sign-in uses `auth/google-signin.client.ts` directly). */
export type RegistryOAuthProviderId = Exclude<OAuthProviderId, 'google-signin'>

export interface OAuthProvider {
  readonly id: OAuthProviderId
  /** `null` = sandbox (no consent screen; completion is simulated). */
  authorizeUrl(a: { state: string; codeChallenge?: string; redirectUri: string; reauth?: boolean }): string | null
  exchange(a: { code: string; codeVerifier?: string; redirectUri: string }): Promise<TokenSet & { profiles: ProviderProfile[] }>
  /** Throws `ProviderError('ERR_REAUTH_REQUIRED')` when a silent refresh is impossible. */
  refresh(refreshToken: string): Promise<TokenSet>
  revoke(token: string): Promise<void>
}

/** Which OAuth provider holds a social account's tokens. */
export const OAUTH_PROVIDER_FOR: Record<Platform, RegistryOAuthProviderId> = { tiktok: 'tiktok', instagram: 'meta', facebook: 'meta', youtube: 'youtube' }

/* ── Drive ─────────────────────────────────────────────────────────── */

export type DriveCreds = { workspaceId: string; connectionId: string; accessToken: () => Promise<string> }

export type DriveItem = {
  id: string
  name: string
  mimeType: string
  parents: string[]
  sizeBytes?: bigint
  modifiedAt: Date
  modifiedByName: string
  starred: boolean
  sharedWithMe: boolean
  width?: number
  height?: number
  durationSec?: number
  thumbnailLink?: string
  webViewLink?: string
  trashed: boolean
}

export interface DriveProvider {
  about(c: DriveCreds): Promise<{ email: string; sub: string; usageBytes: bigint; limitBytes: bigint }>
  /** Full subtree (folders + media). */
  walk(c: DriveCreds, rootFolderId: string): AsyncIterable<DriveItem>
  changes(c: DriveCreds, pageToken: string): Promise<{ items: DriveItem[]; removed: string[]; nextPageToken: string }>
  startPageToken(c: DriveCreds): Promise<string>
  get(c: DriveCreds, fileId: string): Promise<DriveItem | null>
  open(c: DriveCreds, fileId: string, range?: { start: number; end?: number }): Promise<{ stream: Readable; sizeBytes: number; mimeType: string }>
  /** Authenticated thumbnail stream (`size` = longest side in px, Drive's default ~220 when omitted), or null when Drive has none. */
  openThumbnail?(c: DriveCreds, fileId: string, size?: number): Promise<{ stream: Readable; mimeType: string } | null>
}

/* ── Publishing ────────────────────────────────────────────────────── */

export type PublishMedia = {
  driveFileId: string
  name: string
  kind: MediaKind
  sizeBytes: number
  durationSec?: number
  width?: number
  height?: number
  mimeType: string
}

export type PublishContext = {
  target: { id: string; platform: Platform; settings: TargetSettings; caption: string; attempt: number }
  account: { id: string; externalId: string; name: string; accessToken: () => Promise<string>; meta: Record<string, unknown>; sandbox: SandboxAccountFlags; tokenExpiresAt: Date | null; profileUrl: string | null }
  media: PublishMedia[]
  /** Drive stream, never buffered to disk. */
  openMedia(i: number, range?: { start: number; end?: number }): Promise<Readable>
  /** Signed `/api/media/:token` URL (§6.6) for platforms that can only pull media. */
  pullUrl(i: number): string
  /** Resumability state (`publish_targets.providerState`). */
  state: Record<string, unknown>
  saveState(patch: Record<string, unknown>): Promise<void>
  /** Throttled DB writes; throws `CancelledError` once the target was cancelled. */
  onProgress(bytesSent: number, totalBytes: number): Promise<void>
  signal: AbortSignal
}

export type PublishResult = { externalPostId: string; externalUrl?: string }

export interface PublisherProvider {
  readonly platform: Platform
  /** Throws `ProviderError` for hard limits before streaming, when knowable. */
  preflight(ctx: PublishContext): Promise<void>
  publish(ctx: PublishContext): Promise<PublishResult>
}

/* ── Profiles & insights ───────────────────────────────────────────── */

export type AccountCreds = {
  id: string
  workspaceId: string
  platform: Platform
  externalId: string | null
  name: string
  accessToken: () => Promise<string>
  meta: Record<string, unknown>
  sandbox: SandboxAccountFlags
}

export interface ProfileProvider {
  fetch(account: AccountCreds): Promise<ProviderProfile>
}

export type InsightsBatch = {
  daily: { accountId: string; date: string; views: number; engagements: number; published: number; failed: number }[]
  posts: {
    externalPostId: string
    accountId: string
    publishedOn: string
    views: number
    likes: number
    comments: number
    shares: number | null
    saves: number | null
    reach: number | null
  }[]
}

export interface InsightsProvider {
  sync(account: AccountCreds, since: string): Promise<InsightsBatch>
}

/* ── Registry ──────────────────────────────────────────────────────── */

/** Everything a provider implementation may need (they are built by `provider-registry.ts`, not by Nest DI). */
export type ProviderDeps = {
  cfg: AppConfig
  prisma: PrismaService
  clock: ClockService
  redis: Redis
  cipher: TokenCipher
  queues: Queues
  scenario: SandboxScenarioService
}

export type ProviderBundle = {
  drive: DriveProvider
  oauth: Record<RegistryOAuthProviderId, OAuthProvider>
  publishers: Record<Platform, PublisherProvider>
  profiles: Record<Platform, ProfileProvider>
  insights: Record<Platform, InsightsProvider>
}

/** DI tokens (`@Inject(PUBLISHERS) publishers: Record<Platform, PublisherProvider>`). */
export const DRIVE_PROVIDER = Symbol('DRIVE_PROVIDER')
export const OAUTH_PROVIDERS = Symbol('OAUTH_PROVIDERS')
export const PUBLISHERS = Symbol('PUBLISHERS')
export const PROFILE_PROVIDERS = Symbol('PROFILE_PROVIDERS')
export const INSIGHTS_PROVIDERS = Symbol('INSIGHTS_PROVIDERS')
export const PROVIDER_BUNDLE = Symbol('PROVIDER_BUNDLE')
