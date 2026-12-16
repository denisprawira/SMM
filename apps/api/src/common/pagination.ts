/** Page-based pagination with `page` clamped to `[1, pageCount]` (Monitoring). */
export function paginate(total: number, page: number | undefined, size: number) {
  const pageCount = Math.max(1, Math.ceil(total / size))
  const current = Math.min(Math.max(1, Math.floor(page ?? 1)), pageCount)
  return { page: current, pageCount, skip: (current - 1) * size, take: size }
}
