import type { TokenCipher } from '../../infra/crypto/token-cipher.service.js'
import { sandboxToken } from './ids.js'

/** Encrypted fake access + refresh tokens for a sandbox row. */
export function sandboxTokenColumns(cipher: TokenCipher, table: 'social_accounts' | 'drive_connections', rowId: string, expiresAt: Date | null) {
  return {
    accessTokenEnc: cipher.encrypt(sandboxToken(rowId, 'access'), { table, rowId, column: 'access_token' }),
    refreshTokenEnc: cipher.encrypt(sandboxToken(rowId, 'refresh'), { table, rowId, column: 'refresh_token' }),
    tokenExpiresAt: expiresAt,
  }
}
