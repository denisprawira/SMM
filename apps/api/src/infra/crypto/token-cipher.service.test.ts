import { describe, expect, it } from 'vitest'
import { TokenCipher } from './token-cipher.service.js'

const k1 = { id: 'k1', key: Buffer.alloc(32, 1) }
const k2 = { id: 'k2', key: Buffer.alloc(32, 2) }
const aad = { table: 'social_accounts', rowId: 'acc_tt_studio', column: 'access_token' }

describe('TokenCipher', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const c = TokenCipher.fromKeys([k1])
    const a = c.encrypt('secret-token', aad)
    const b = c.encrypt('secret-token', aad)
    expect(a).not.toBe(b)
    expect(a).toMatch(/^v1:k1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]+$/)
    expect(c.decrypt(a, aad)).toBe('secret-token')
  })

  it('rejects tampering', () => {
    const c = TokenCipher.fromKeys([k1])
    const parts = c.encrypt('secret-token', aad).split(':')
    const ct = Buffer.from(parts[4]!, 'base64url')
    ct[0] = ct[0]! ^ 1
    parts[4] = ct.toString('base64url')
    expect(() => c.decrypt(parts.join(':'), aad)).toThrow()
  })

  it('binds the ciphertext to its row and column (AAD)', () => {
    const c = TokenCipher.fromKeys([k1])
    const ct = c.encrypt('secret-token', aad)
    expect(() => c.decrypt(ct, { ...aad, rowId: 'acc_other_tt' })).toThrow()
    expect(() => c.decrypt(ct, { ...aad, column: 'refresh_token' })).toThrow()
  })

  it('rotation: newest key encrypts, older keys still decrypt', () => {
    const old = TokenCipher.fromKeys([k1]).encrypt('legacy', aad)
    const rotated = TokenCipher.fromKeys([k2, k1])
    expect(rotated.decrypt(old, aad)).toBe('legacy')
    expect(rotated.encrypt('fresh', aad).split(':')[1]).toBe('k2')
    expect(() => TokenCipher.fromKeys([k2]).decrypt(old, aad)).toThrow(/Unknown encryption key/)
  })

  it('encryptOptional passes null through', () => {
    expect(TokenCipher.fromKeys([k1]).encryptOptional(null, aad)).toBeNull()
  })
})
