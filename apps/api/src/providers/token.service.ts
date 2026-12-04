import { Inject, Injectable, Logger } from '@nestjs/common'
import { accountLabel, type Platform } from '@smm/shared'
import type { Redis } from 'ioredis'
import { ClockService } from '../infra/clock/clock.service.js'
import { TokenCipher } from '../infra/crypto/token-cipher.service.js'
import { PrismaService } from '../infra/prisma/prisma.service.js'
import { REDIS_KEY } from '../infra/queue/queue-names.js'
import { REDIS } from '../infra/queue/redis.provider.js'
import { ProviderError } from './provider-errors.js'
import { OAUTH_PROVIDER_FOR, OAUTH_PROVIDERS, type OAuthProvider, type RegistryOAuthProviderId, type TokenSet } from './provider.types.js'

const REFRESH_WINDOW_MS = 5 * 60_000
const LOCK_MS = 10_000

type TokenRow = { id: string; accessTokenEnc: string | null; refreshTokenEnc: string | null; tokenExpiresAt: Date | null }
type SocialAccountRow = { id: string; workspaceId: string; platform: string; name: string; handle: string }
type Table = 'social_accounts' | 'drive_connections'

/**
 * The only code that decrypts provider tokens (DESIGN §6.2). Refreshes when the access token expires within 5 min,
 * under a Redis lock so concurrent workers refresh once. A refresh that needs the user (`ERR_REAUTH_REQUIRED`,
 * `invalid_grant`) moves an active connected social account to `reauth`, queues one outbox event, and throws
 * `ProviderError('ERR_TOKEN_EXPIRED')`.
 */
@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: TokenCipher,
    private readonly clock: ClockService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(OAUTH_PROVIDERS) private readonly oauth: Record<RegistryOAuthProviderId, OAuthProvider>,
  ) {}

  /* ── Writing ─────────────────────────────────────────────────────── */

  /** Encrypted column values for a token set (AAD-bound to the row). */
  seal(table: Table, rowId: string, t: Pick<TokenSet, 'accessToken' | 'refreshToken' | 'expiresAt'>) {
    return {
      accessTokenEnc: this.cipher.encrypt(t.accessToken, { table, rowId, column: 'access_token' }),
      refreshTokenEnc: this.cipher.encryptOptional(t.refreshToken, { table, rowId, column: 'refresh_token' }),
      tokenExpiresAt: t.expiresAt ?? null,
    }
  }

  async storeAccountTokens(accountId: string, t: TokenSet) {
    await this.prisma.socialAccount.update({ where: { id: accountId }, data: { ...this.seal('social_accounts', accountId, t), scopes: t.scopes } })
  }

  async storeDriveTokens(connectionId: string, t: TokenSet) {
    await this.prisma.driveConnection.update({ where: { id: connectionId }, data: this.seal('drive_connections', connectionId, t) })
  }

  /* ── Reading ─────────────────────────────────────────────────────── */

  /** Decrypted refresh token of a social account (for revoke on disconnect), or null. */
  async accountRefreshToken(accountId: string): Promise<string | null> {
    const row = await this.prisma.socialAccount.findUnique({ where: { id: accountId }, select: { refreshTokenEnc: true, accessTokenEnc: true } })
    if (!row?.refreshTokenEnc) return null
    return this.cipher.decrypt(row.refreshTokenEnc, { table: 'social_accounts', rowId: accountId, column: 'refresh_token' })
  }

  /** Valid access token for a social account (refreshing it when needed). */
  async getAccessToken(accountId: string): Promise<string> {
    const account = await this.prisma.socialAccount.findUnique({ where: { id: accountId } })
    if (!account) throw new ProviderError('ERR_TOKEN_EXPIRED', false, { account: accountId })
    return this.resolve('social_accounts', account, this.oauth[OAUTH_PROVIDER_FOR[account.platform as Platform]], async () => {
      await this.markAccountReauthRow(account)
      return new ProviderError('ERR_TOKEN_EXPIRED', false, { account: account.handle.startsWith('@') ? account.handle : account.name })
    })
  }

  /** Mark an active account after a provider rejects a previously valid token during a publish call. */
  async markAccountReauth(accountId: string): Promise<boolean> {
    const account = await this.prisma.socialAccount.findUnique({
      where: { id: accountId },
      select: { id: true, workspaceId: true, platform: true, name: true, handle: true },
    })
    return account ? this.markAccountReauthRow(account) : false
  }

  private async markAccountReauthRow(account: SocialAccountRow): Promise<boolean> {
    const changed = await this.prisma.$transaction(async (tx) => {
      const result = await tx.socialAccount.updateMany({
        where: { id: account.id, workspaceId: account.workspaceId, status: 'connected', reconnecting: false, deletedAt: null },
        data: { status: 'reauth', syncing: false },
      })
      if (!result.count) return false
      await tx.notification.create({
        data: {
          workspaceId: account.workspaceId,
          eventId: 'account_reauth',
          payload: { accountId: account.id, platform: account.platform, label: accountLabel(account) },
        },
      })
      return true
    })
    if (changed) this.logger.warn(`Account ${account.id} needs re-authentication`)
    return changed
  }

  /** Valid access token for a workspace's Drive connection. */
  async getDriveAccessToken(connectionId: string): Promise<string> {
    const conn = await this.prisma.driveConnection.findUnique({ where: { id: connectionId } })
    if (!conn) throw new ProviderError('ERR_REAUTH_REQUIRED', false)
    return this.resolve('drive_connections', conn, this.oauth['google-drive'], async () => new ProviderError('ERR_REAUTH_REQUIRED', false, {}, 401, 'Google Drive needs to be reconnected'))
  }

  private async resolve(table: Table, row: TokenRow, provider: OAuthProvider, onReauth: () => Promise<ProviderError>): Promise<string> {
    if (!row.accessTokenEnc) throw await onReauth()
    if (!this.expiresSoon(row)) return this.decryptAccess(table, row)

    const lockKey = REDIS_KEY.tokenLock(row.id)
    const deadline = Date.now() + LOCK_MS
    while (!(await this.redis.set(lockKey, '1', 'PX', LOCK_MS, 'NX'))) {
      if (Date.now() > deadline) throw new ProviderError('ERR_PROVIDER_UNAVAILABLE', true, {}, undefined, 'Timed out waiting for a token refresh')
      await new Promise((r) => setTimeout(r, 200))
      const fresh = await this.reload(table, row.id)
      if (fresh?.accessTokenEnc && !this.expiresSoon(fresh)) return this.decryptAccess(table, fresh)
    }
    try {
      const current = (await this.reload(table, row.id)) ?? row
      if (current.accessTokenEnc && !this.expiresSoon(current)) return this.decryptAccess(table, current)
      if (!current.refreshTokenEnc) throw await onReauth()
      const refreshToken = this.cipher.decrypt(current.refreshTokenEnc, { table, rowId: row.id, column: 'refresh_token' })
      let next: TokenSet
      try {
        next = await provider.refresh(refreshToken)
      } catch (e) {
        const reauth = e instanceof ProviderError ? e.code === 'ERR_REAUTH_REQUIRED' : /invalid_grant/i.test(String((e as Error)?.message))
        if (reauth) throw await onReauth()
        throw e
      }
      const sealed = this.seal(table, row.id, { ...next, refreshToken: next.refreshToken ?? refreshToken })
      if (table === 'social_accounts') await this.prisma.socialAccount.update({ where: { id: row.id }, data: sealed })
      else await this.prisma.driveConnection.update({ where: { id: row.id }, data: sealed })
      return next.accessToken
    } finally {
      await this.redis.del(lockKey)
    }
  }

  private expiresSoon(row: TokenRow) {
    return !!row.tokenExpiresAt && row.tokenExpiresAt.getTime() - this.clock.nowMs() < REFRESH_WINDOW_MS
  }

  private decryptAccess(table: Table, row: TokenRow) {
    return this.cipher.decrypt(row.accessTokenEnc!, { table, rowId: row.id, column: 'access_token' })
  }

  private reload(table: Table, id: string): Promise<TokenRow | null> {
    const select = { id: true, accessTokenEnc: true, refreshTokenEnc: true, tokenExpiresAt: true } as const
    return table === 'social_accounts' ? this.prisma.socialAccount.findUnique({ where: { id }, select }) : this.prisma.driveConnection.findUnique({ where: { id }, select })
  }
}
