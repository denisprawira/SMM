import { describe, expect, it } from 'vitest'
import { addDaysIso, CALENDAR_TIMEZONES, calendarTzIana, calendarTzLabel, dateInZone, daysBetweenIso, minutesInZone, wallClock, wallClockInstant, zonedInstant } from './time.ts'

describe('zonedInstant', () => {
  it('wall clock → instant (EST/EDT, DST edges)', () => {
    expect(zonedInstant('2025-11-21', 10 * 60 + 40, 'America/New_York').toISOString()).toBe('2025-11-21T15:40:00.000Z')
    expect(zonedInstant('2025-07-01', 9 * 60, 'America/New_York').toISOString()).toBe('2025-07-01T13:00:00.000Z')
    // Fall back (Nov 2 2025, 1:30 AM happens twice) → first occurrence (EDT)
    expect(zonedInstant('2025-11-02', 90, 'America/New_York').toISOString()).toBe('2025-11-02T05:30:00.000Z')
    // Spring forward (Mar 9 2025, 2:30 AM doesn't exist) → resolves with the pre-gap offset (= 1:30 AM EST).
    // Ported verbatim from the create-post mock; api and web share this function, so both agree.
    expect(zonedInstant('2025-03-09', 150, 'America/New_York').toISOString()).toBe('2025-03-09T06:30:00.000Z')
    expect(zonedInstant('2025-11-27', 18 * 60, 'America/Los_Angeles').toISOString()).toBe('2025-11-28T02:00:00.000Z')
    expect(zonedInstant('2025-11-27', 0, 'UTC').toISOString()).toBe('2025-11-27T00:00:00.000Z')
  })
})

describe('zone helpers', () => {
  const at = new Date('2025-11-21T17:30:00Z')
  it('instant → date / minutes / wall clock', () => {
    expect(dateInZone(at, 'America/New_York')).toBe('2025-11-21')
    expect(dateInZone(new Date('2025-11-22T03:00:00Z'), 'America/New_York')).toBe('2025-11-21')
    expect(minutesInZone(at, 'America/New_York')).toBe(12 * 60 + 30)
    expect(wallClock(at, 'America/New_York')).toBe('2025-11-21T12:30')
    expect(wallClock(new Date('2025-11-21T05:00:00Z'), 'America/New_York')).toBe('2025-11-21T00:00')
  })
  it('wallClockInstant round-trips and rejects junk', () => {
    expect(wallClockInstant('2025-11-21T12:30', 'America/New_York')?.toISOString()).toBe(at.toISOString())
    expect(wallClockInstant('2025-11-21 12:30', 'UTC')).toBeNull()
    expect(wallClockInstant('2025-11-21T25:00', 'UTC')).toBeNull()
  })
  it('calendar zones accept label or IANA', () => {
    expect(calendarTzLabel('America/New_York')).toBe('America/New_York (EST)')
    expect(calendarTzIana('America/Los_Angeles (PST)')).toBe('America/Los_Angeles')
    expect(calendarTzIana('UTC')).toBe('UTC')
    expect(calendarTzIana('Mars/Olympus')).toBeNull()
    // Any catalog zone works server-side, even if a picker doesn't list it (Denver, Berlin…).
    expect(calendarTzIana('America/Denver (MST)')).toBe('America/Denver')
    expect(calendarTzLabel('Europe/Berlin')).toBe('Europe/Berlin (CET)')
    expect(CALENDAR_TIMEZONES.map((t) => t.label)).toEqual(['America/New_York (EST)', 'America/Chicago (CST)', 'America/Los_Angeles (PST)', 'Europe/London (GMT)', 'Asia/Jakarta (WIB)', 'UTC'])
  })
  it('date arithmetic', () => {
    expect(addDaysIso('2025-11-30', 1)).toBe('2025-12-01')
    expect(addDaysIso('2025-11-21', -89)).toBe('2025-08-24')
    expect(daysBetweenIso('2025-08-24', '2025-11-21')).toBe(89)
  })
})
