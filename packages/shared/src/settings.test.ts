import { describe, expect, it } from 'vitest'
import {
  ASSIGNABLE_ROLE_OPTIONS,
  InviteBodySchema,
  NOTIFICATION_CATALOG,
  ProfileUpdateSchema,
  SETTINGS_TIME_ZONES,
  WorkspaceUpdateSchema,
  profileErrors,
  workspaceErrors,
} from './settings.ts'

describe('settings option lists (UI copy unchanged)', () => {
  it('time zone picker = the mock’s 9 zones and labels', () => {
    expect(SETTINGS_TIME_ZONES).toEqual([
      { value: 'America/New_York', label: 'America/New_York (EST, UTC−5)', short: 'EST' },
      { value: 'America/Chicago', label: 'America/Chicago (CST, UTC−6)', short: 'CST' },
      { value: 'America/Denver', label: 'America/Denver (MST, UTC−7)', short: 'MST' },
      { value: 'America/Los_Angeles', label: 'America/Los_Angeles (PST, UTC−8)', short: 'PST' },
      { value: 'Europe/London', label: 'Europe/London (GMT, UTC+0)', short: 'GMT' },
      { value: 'Europe/Berlin', label: 'Europe/Berlin (CET, UTC+1)', short: 'CET' },
      { value: 'Asia/Jakarta', label: 'Asia/Jakarta (WIB, UTC+7)', short: 'WIB' },
      { value: 'Asia/Singapore', label: 'Asia/Singapore (SGT, UTC+8)', short: 'SGT' },
      { value: 'Australia/Sydney', label: 'Australia/Sydney (AEDT, UTC+11)', short: 'AEDT' },
    ])
  })

  it('role legend and notification catalog', () => {
    expect(ASSIGNABLE_ROLE_OPTIONS.map((r) => r.value)).toEqual(['admin', 'editor', 'contributor', 'viewer'])
    expect(NOTIFICATION_CATALOG.map((e) => e.id)).toEqual(['publish_failed', 'post_published', 'post_upcoming', 'account_reauth', 'drive_issue', 'weekly_summary', 'team_activity'])
  })
})

describe('validators mirror the cards', () => {
  it('workspace', () => {
    expect(workspaceErrors({ name: 'Northwind Studio', slug: 'northwind' })).toEqual({})
    expect(workspaceErrors({ name: ' ', slug: 'Bad Slug' })).toEqual({ name: 'Workspace name is required.', slug: 'Use only lowercase letters, numbers and dashes.' })
    expect(workspaceErrors({ name: 'x'.repeat(49), slug: 'ab' })).toEqual({ name: 'Keep the name under 48 characters.', slug: 'Use at least 3 characters.' })
    expect(workspaceErrors({ name: 'ok', slug: 'abc-' }).slug).toBe('The URL can’t start or end with a dash.')
    expect(workspaceErrors({ name: 'ok', slug: '' }).slug).toBe('Workspace URL is required.')
  })

  it('profile', () => {
    expect(profileErrors({ fullName: 'Maya' })).toEqual({})
    expect(profileErrors({ fullName: '  ' }).fullName).toBe('Full name is required.')
    expect(profileErrors({ fullName: 'x'.repeat(61) }).fullName).toBe('Keep your name under 60 characters.')
  })
})

describe('request schemas', () => {
  it('workspace PUT trims the name and keeps key order', () => {
    const out = WorkspaceUpdateSchema.parse({ name: ' Northwind ', slug: 'northwind', logo: null, timeZone: 'UTC', weekStart: 'monday' })
    expect(JSON.stringify(out)).toBe(JSON.stringify({ name: 'Northwind', slug: 'northwind', logo: null, timeZone: 'UTC', weekStart: 'monday' }))
    const bad = WorkspaceUpdateSchema.safeParse({ name: 'N', slug: 'n', logo: null, timeZone: 'America/New_York', weekStart: 'monday' })
    expect(bad.success).toBe(false)
    expect(bad.error?.issues[0]).toMatchObject({ path: ['slug'], message: 'Use at least 3 characters.' })
    expect(WorkspaceUpdateSchema.safeParse({ name: 'N', slug: 'northwind', logo: null, timeZone: 'Mars/Base', weekStart: 'monday' }).success).toBe(false)
  })

  it('profile PUT drops the email and trims the name', () => {
    const out = ProfileUpdateSchema.parse({ fullName: ' Maya ', email: 'x@y.z', photo: null, timeZone: 'workspace', dateFormat: 'mdy-12' })
    expect(out).toEqual({ fullName: 'Maya', photo: null, timeZone: 'workspace', dateFormat: 'mdy-12' })
  })

  it('invite normalises the email', () => {
    expect(InviteBodySchema.parse({ email: '  Alex@Agency.IO ', role: 'editor' })).toEqual({ email: 'alex@agency.io', role: 'editor' })
    expect(InviteBodySchema.safeParse({ email: 'alex@agency', role: 'editor' }).success).toBe(false)
    expect(InviteBodySchema.safeParse({ email: 'alex@agency.io', role: 'owner' }).success).toBe(false)
  })
})
