import { describe, expect, it } from 'vitest'
import { mulberry32 } from './rng.js'
import { nyInstant, parseNyDisplay } from './time.js'

describe('seed time helpers', () => {
  it('parses monitoring display times in New York', () => {
    expect(parseNyDisplay('Nov 18, 4:12 PM').toISOString()).toBe('2025-11-18T21:12:00.000Z')
    expect(parseNyDisplay('Nov 20, 10:05 AM').toISOString()).toBe('2025-11-20T15:05:00.000Z')
    expect(parseNyDisplay('Nov 1, 12:00 AM').toISOString()).toBe('2025-11-01T04:00:00.000Z')
    expect(nyInstant('2025-11-21', 10 * 60 + 40).toISOString()).toBe('2025-11-21T15:40:00.000Z')
  })
  it('mulberry32 is deterministic', () => {
    const a = mulberry32(20261121)
    const b = mulberry32(20261121)
    expect([a(), a(), a()]).toEqual([b(), b(), b()])
  })
})
