/** JSON-safe value (BigInt → number) for Prisma rows that end up in responses or Json columns. */
export function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? Number(v) : v))) as T
}
