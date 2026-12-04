import { describe, expect, it } from 'vitest'
import { accessValue, folderPath, inviteInitials, inviteOnLabel, lastActiveLabel, nameFromEmail, platformIntegrations, platformSummary } from './settings-format.js'

const NOW = new Date('2025-11-21T15:40:00.000Z') // Fri Nov 21 2025, 10:40 AM New York
const NY = 'America/New_York'
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000)

describe('lastActiveLabel (workspace time zone)', () => {
  it('seed figures: Now · 2h ago · Yesterday · Nov 17 · Nov 12', () => {
    expect(lastActiveLabel(NOW, NOW, NY)).toBe('Now')
    expect(lastActiveLabel(minutesAgo(120), NOW, NY)).toBe('2h ago')
    expect(lastActiveLabel(new Date('2025-11-20T15:00:00Z'), NOW, NY)).toBe('Yesterday')
    expect(lastActiveLabel(new Date('2025-11-17T17:00:00Z'), NOW, NY)).toBe('Nov 17')
    expect(lastActiveLabel(new Date('2025-11-12T17:00:00Z'), NOW, NY)).toBe('Nov 12')
  })

  it('boundaries', () => {
    expect(lastActiveLabel(minutesAgo(4), NOW, NY)).toBe('Now')
    expect(lastActiveLabel(minutesAgo(5), NOW, NY)).toBe('1h ago')
    expect(lastActiveLabel(minutesAgo(59), NOW, NY)).toBe('1h ago')
    expect(lastActiveLabel(minutesAgo(179), NOW, NY)).toBe('2h ago')
    // 00:30 NY today is still "same day"; 23:59 NY yesterday is "Yesterday".
    expect(lastActiveLabel(new Date('2025-11-21T05:30:00Z'), NOW, NY)).toBe('10h ago')
    expect(lastActiveLabel(new Date('2025-11-21T04:59:00Z'), NOW, NY)).toBe('Yesterday')
    expect(lastActiveLabel(new Date('2025-11-20T05:00:00Z'), NOW, NY)).toBe('Yesterday')
    expect(lastActiveLabel(new Date('2025-11-19T23:00:00Z'), NOW, NY)).toBe('Nov 19')
    expect(lastActiveLabel(new Date('2025-11-19T04:00:00Z'), NOW, NY)).toBe('Nov 18')
    // Clock moved back in the sandbox: never "in the future".
    expect(lastActiveLabel(new Date(NOW.getTime() + 3_600_000), NOW, NY)).toBe('Now')
    expect(lastActiveLabel(null, NOW, NY)).toBe('—')
  })

  it('uses the given zone for the day boundary', () => {
    // 02:00Z Nov 21 = Nov 20 9 PM in New York, but Nov 21 in Berlin.
    expect(lastActiveLabel(new Date('2025-11-21T02:00:00Z'), NOW, NY)).toBe('Yesterday')
    expect(lastActiveLabel(new Date('2025-11-21T02:00:00Z'), NOW, 'Europe/Berlin')).toBe('13h ago')
  })
})

describe('invite labels', () => {
  it('Invited by Maya · Nov 20 / Today; initials AL', () => {
    expect(inviteOnLabel(new Date('2025-11-20T15:00:00Z'), NOW, NY)).toBe('Nov 20')
    expect(inviteOnLabel(minutesAgo(1), NOW, NY)).toBe('Today')
    expect(inviteInitials('alex@agency.io')).toBe('AL')
  })

  it('placeholder name from an email', () => {
    expect(nameFromEmail('alex@agency.io')).toBe('Alex')
    expect(nameFromEmail('alex.kim@agency.io')).toBe('Alex Kim')
  })
})

describe('accessValue', () => {
  const existing = new Set(['acc_tt_lena', 'acc_ig_lena', 'acc_ig_studio', 'acc_tt_studio', 'acc_ig_shop', 'acc_fb_studio'])
  it('counts restricted ids that still exist; owner/admin/accessAll → all', () => {
    expect(accessValue({ role: 'editor', accessAll: false, accessAccountIds: ['acc_tt_lena', 'acc_ig_lena', 'acc_ig_studio', 'acc_tt_studio'] }, existing)).toBe(4)
    expect(accessValue({ role: 'contributor', accessAll: false, accessAccountIds: ['acc_ig_studio', 'acc_ig_shop'] }, existing)).toBe(2)
    expect(accessValue({ role: 'editor', accessAll: false, accessAccountIds: ['acc_tt_studio', 'acc_gone', 'acc_tt_studio'] }, existing)).toBe(1)
    expect(accessValue({ role: 'viewer', accessAll: true, accessAccountIds: [] }, existing)).toBe('all')
    expect(accessValue({ role: 'admin', accessAll: false, accessAccountIds: ['acc_tt_studio'] }, existing)).toBe('all')
    expect(accessValue({ role: 'owner', accessAll: false, accessAccountIds: [] }, existing)).toBe('all')
  })
})

describe('platform rows', () => {
  it('seed summaries', () => {
    expect(platformSummary('tiktok', ['connected', 'connecting'])).toBe('2 accounts · 1 connecting')
    expect(platformSummary('instagram', ['connected', 'reauth', 'connected'])).toBe('3 accounts · 1 needs reauth')
    expect(platformSummary('facebook', ['connected', 'reauth'])).toBe('2 Pages · 1 needs reauth')
    expect(platformSummary('youtube', ['connected', 'disconnected'])).toBe('2 channels · 1 disconnected')
  })

  it('singular, empty and several issues', () => {
    expect(platformSummary('facebook', ['connected'])).toBe('1 Page')
    expect(platformSummary('youtube', [])).toBe('0 channels')
    expect(platformSummary('tiktok', ['connecting', 'reauth', 'disconnected', 'reauth'])).toBe('4 accounts · 1 connecting · 2 needs reauth · 1 disconnected')
  })

  it('Figma order, reauth counts and health fallback', () => {
    const rows = platformIntegrations(
      [
        { platform: 'youtube', status: 'connected' },
        { platform: 'instagram', status: 'reauth' },
      ],
      new Map([['youtube', { health: 'degraded', label: 'Degraded — uploads slower than usual' }]]),
    )
    expect(rows.map((r) => [r.platform, r.summary, r.reauth, r.health, r.healthLabel])).toEqual([
      ['tiktok', '0 accounts', 0, 'operational', 'Operational'],
      ['instagram', '1 account · 1 needs reauth', 1, 'operational', 'Operational'],
      ['facebook', '0 Pages', 0, 'operational', 'Operational'],
      ['youtube', '1 channel', 0, 'degraded', 'Degraded — uploads slower than usual'],
    ])
    expect(Object.keys(rows[0]!)).toEqual(['platform', 'api', 'summary', 'permissions', 'reauth', 'health', 'healthLabel'])
  })
})

describe('folderPath', () => {
  const folders = [
    { driveId: 'root', name: 'My Drive', parentDriveId: null },
    { driveId: 'northwind', name: 'Northwind', parentDriveId: 'root' },
    { driveId: 'content-2025', name: 'Content 2025', parentDriveId: 'northwind' },
  ]
  it('root → folder names', () => {
    expect(folderPath('content-2025', folders)).toBe('My Drive / Northwind / Content 2025')
    expect(folderPath('root', folders)).toBe('My Drive')
    expect(folderPath('missing', folders)).toBeNull()
  })
  it('survives a parent cycle', () => {
    expect(folderPath('a', [{ driveId: 'a', name: 'A', parentDriveId: 'b' }, { driveId: 'b', name: 'B', parentDriveId: 'a' }])).toBe('B / A')
  })
})
