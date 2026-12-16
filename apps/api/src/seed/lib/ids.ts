import { randomBytes } from 'node:crypto'

const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz'

/** `prefix_` + n base36 chars (crypto random): `acc_`, `post_`, `inv_` ids. */
export function newId(prefix: string, length = 10) {
  const bytes = randomBytes(length)
  let s = ''
  for (const b of bytes) s += BASE36[b % 36]
  return `${prefix}_${s}`
}

/** `job_` + 6 hex (callers retry on the rare collision). */
export const newJobId = () => `job_${randomBytes(3).toString('hex')}`

/** Fake provider token stored (encrypted) for sandbox rows, so live and sandbox share the decrypt path. */
export const sandboxToken = (rowId: string, kind: 'access' | 'refresh' = 'access') => `sandbox-${kind}-${rowId}`
