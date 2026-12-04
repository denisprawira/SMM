import { describe, expect, it } from 'vitest'
import { aspectLabel, compactCount, formatDuration, formatMonthDayTimeIn, formatTimeIn, minutesLabel, relativeTime, round1, round2 } from './format.ts'
import { initialsOf, accountDisplayLabel, accountLabel, firstNameOf } from './primitives.ts'

describe('format', () => {
  it('compactCount matches the analytics mock', () => {
    expect([1_284_000, 842_000, 64_200, 5_940, 612, 999_499, 99_949].map(compactCount)).toEqual(['1.28M', '842K', '64.2K', '5.9K', '612', '999K', '99.9K'])
  })
  it('relativeTime', () => {
    const now = Date.parse('2025-11-21T15:40:00Z')
    expect(relativeTime(now - 30_000, now)).toBe('just now')
    expect(relativeTime(now - 14 * 60_000, now)).toBe('14 min ago')
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3h ago')
    expect(relativeTime(now - 26 * 3_600_000, now)).toBe('1 day ago')
    expect(relativeTime(now - 50 * 3_600_000, now)).toBe('2 days ago')
  })
  it('durations, clock labels, aspect', () => {
    expect([42, 768, 60, 662].map(formatDuration)).toEqual(['0:42', '12:48', '1:00', '11:02'])
    expect([0, 540, 750, 1080, 1440 + 30, -30].map(minutesLabel)).toEqual(['12:00 AM', '9:00 AM', '12:30 PM', '6:00 PM', '12:30 AM', '11:30 PM'])
    expect(aspectLabel(1080, 1920)).toBe('9:16')
    expect(aspectLabel(3024, 4032)).toBe('3:4')
    expect(aspectLabel(0, 0)).toBe('')
    expect(round1(6.849)).toBe(6.8)
    expect(round2(1.244)).toBe(1.24)
  })
  it('zoned formatters', () => {
    const d = new Date('2025-11-18T21:12:00Z')
    expect(formatTimeIn(d, 'America/New_York')).toBe('4:12 PM')
    expect(formatMonthDayTimeIn(d, 'America/New_York')).toBe('Nov 18, 4:12 PM')
  })
  it('names', () => {
    expect(initialsOf('Maya Rahman')).toBe('MR')
    expect(initialsOf('  lena  ortiz van ')).toBe('LO')
    expect(firstNameOf('Maya Rahman')).toBe('Maya')
    expect(accountDisplayLabel({ platform: 'instagram', name: 'Northwind Studio', handle: '@northwind.studio' })).toBe('@northwind.studio')
    expect(accountDisplayLabel({ platform: 'facebook', name: 'Northwind Studio', handle: 'facebook.com/northwindstudio' })).toBe('Northwind Studio')
    expect(accountLabel({ name: 'Northwind Outlet', handle: 'facebook.com/outlet' })).toBe('Northwind Outlet')
  })
})
