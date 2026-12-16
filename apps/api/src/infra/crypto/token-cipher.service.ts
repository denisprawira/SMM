import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { AppConfig, type EncryptionKey } from '../../config/env.js'

/** What a ciphertext is bound to: `${table}:${rowId}:${column}` is the AAD, so it cannot be moved to another row. */
export type CipherAad = { table: string; rowId: string; column: string }

const aadOf = (a: CipherAad) => Buffer.from(`${a.table}:${a.rowId}:${a.column}`, 'utf8')

/**
 * AES-256-GCM token encryption (DESIGN §4.1). Format `v1:<keyId>:<iv b64url 12B>:<tag b64url 16B>:<ct b64url>`.
 * The first configured key encrypts; every configured key decrypts (rotation).
 */
@Injectable()
export class TokenCipher {
  private readonly keys: EncryptionKey[]

  constructor(cfg: AppConfig) {
    this.keys = cfg.encryptionKeys
  }

  /** For scripts/seeds outside Nest DI. */
  static fromKeys(keys: EncryptionKey[]) {
    return new TokenCipher({ encryptionKeys: keys } as AppConfig)
  }

  encrypt(plaintext: string, aad: CipherAad): string {
    const { id, key } = this.keys[0]!
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(aadOf(aad))
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return ['v1', id, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':')
  }

  decrypt(payload: string, aad: CipherAad): string {
    const parts = payload.split(':')
    if (parts.length !== 5 || parts[0] !== 'v1') throw new Error('Unsupported ciphertext format')
    const [, keyId, iv, tag, ct] = parts as [string, string, string, string, string]
    const key = this.keys.find((k) => k.id === keyId)
    if (!key) throw new Error(`Unknown encryption key id "${keyId}"`)
    const decipher = createDecipheriv('aes-256-gcm', key.key, Buffer.from(iv, 'base64url'))
    decipher.setAAD(aadOf(aad))
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8')
  }

  /** `encrypt` that passes `null`/`undefined` through (optional refresh tokens). */
  encryptOptional(plaintext: string | null | undefined, aad: CipherAad): string | null {
    return plaintext == null ? null : this.encrypt(plaintext, aad)
  }
}
