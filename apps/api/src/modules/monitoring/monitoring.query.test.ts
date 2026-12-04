import { describe, expect, it } from 'vitest'
import { countsSql, escapeLike, postPageSql, scopedCte, scopeWindow, targetRowsSql, type MonitoringScope } from './monitoring.query.js'

const NY = 'America/New_York'
const base: MonitoringScope = { workspaceId: 'ws_northwind', from: null, to: null, includeUnscheduled: true }

describe('scopeWindow', () => {
  it('month / rolling ranges → workspace-zone instants', () => {
    expect(scopeWindow('nov-2025', '2025-11-21', NY)).toEqual({ from: new Date('2025-11-01T04:00:00.000Z'), to: new Date('2025-12-01T05:00:00.000Z'), includeUnscheduled: true })
    expect(scopeWindow('oct-2025', '2025-11-21', NY)).toEqual({ from: new Date('2025-10-01T04:00:00.000Z'), to: new Date('2025-11-01T04:00:00.000Z'), includeUnscheduled: false })
    expect(scopeWindow('last-7', '2025-11-21', NY)).toEqual({ from: new Date('2025-11-15T05:00:00.000Z'), to: new Date('2025-11-22T05:00:00.000Z'), includeUnscheduled: false })
    expect(scopeWindow('next-7', '2025-11-21', NY)).toEqual({ from: new Date('2025-11-21T05:00:00.000Z'), to: new Date('2025-11-28T05:00:00.000Z'), includeUnscheduled: false })
  })
})

describe('escapeLike (REVIEW W6-1)', () => {
  it('escapes LIKE metacharacters', () => {
    expect(escapeLike('100%_off\\x')).toBe('100\\%\\_off\\\\x')
    expect(escapeLike('teaser')).toBe('teaser')
  })
})

describe('SQL builder', () => {
  it('always scopes by workspace and live posts', () => {
    const sql = scopedCte(base)
    expect(sql.text).toContain('p."workspaceId" = $1')
    expect(sql.text).toContain('p."deletedAt" IS NULL')
    expect(sql.values).toEqual(['ws_northwind'])
    expect(sql.text).not.toContain('ILIKE')
  })

  it('range bounds compare UTC wall time; unscheduled drafts only when asked', () => {
    const month = scopedCte({ ...base, ...scopeWindow('nov-2025', '2025-11-21', NY) })
    expect(month.text).toMatch(/\(\(sch\.at >= \$2::timestamp AND sch\.at < \$3::timestamp\) OR sch\.at IS NULL\)/)
    expect(month.values).toEqual(['ws_northwind', '2025-11-01T04:00:00.000Z', '2025-12-01T05:00:00.000Z'])
    const week = scopedCte({ ...base, ...scopeWindow('last-7', '2025-11-21', NY) })
    expect(week.text).not.toContain('sch.at IS NULL')
  })

  it('search is a parameterised, escaped ILIKE on title or first file name', () => {
    const sql = scopedCte({ ...base, q: '50%' })
    expect(sql.text).toContain(`p.title ILIKE $2 ESCAPE '\\' OR COALESCE(med.name, '') ILIKE $3 ESCAPE '\\'`)
    expect(sql.values.slice(1)).toEqual(['%50\\%%', '%50\\%%'])
  })

  it('platform / account filter the targets', () => {
    const sql = scopedCte({ ...base, platform: 'tiktok', accountId: 'acc_tt_studio' })
    expect(sql.text).toContain('t.platform::text = $2 AND t."accountId" = $3')
    expect(sql.values).toEqual(['ws_northwind', 'tiktok', 'acc_tt_studio'])
  })

  it('queries order posts by seq DESC and targets by position', () => {
    expect(countsSql(base).text).toContain('GROUP BY status')
    const page = postPageSql(base, 'failed', 8, 8)
    expect(page.text).toMatch(/WHERE status = \$2\s+GROUP BY "postId", seq ORDER BY seq DESC LIMIT \$3 OFFSET \$4/)
    expect(page.values).toEqual(['ws_northwind', 'failed', 8, 8])
    expect(targetRowsSql(base, undefined).text).toMatch(/ORDER BY seq DESC, position ASC$/)
    expect(targetRowsSql(base, undefined, { skip: 16, take: 16 }).values).toEqual(['ws_northwind', 16, 16])
  })
})
