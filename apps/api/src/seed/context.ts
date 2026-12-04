import type { TokenCipher } from '../infra/crypto/token-cipher.service.js'

/** Passed to every seed step. `now` is the seed anchor (CLOCK_NOW, Fri Nov 21 2025 15:40Z). */
export type SeedContext = { now: Date; cipher: TokenCipher }
