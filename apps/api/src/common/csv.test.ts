import { describe, expect, it } from 'vitest'
import { csvCell, toCsv } from './csv.js'
import { paginate } from './pagination.js'

describe('csv (mock-identical escaping)', () => {
  it('quotes only on comma, quote or newline; doubles inner quotes', () => {
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('Studio tour — 60s cut')).toBe('Studio tour — 60s cut')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
    expect(csvCell(null)).toBe('')
    expect(csvCell(42)).toBe('42')
  })

  it('joins lines with \\n, no BOM, no trailing newline', () => {
    const out = toCsv([
      ['Job ID', 'Post'],
      ['job_1', 'Q&A, live'],
    ])
    expect(out).toBe('Job ID,Post\njob_1,"Q&A, live"')
    expect(out.charCodeAt(0)).not.toBe(0xfeff)
  })
})

describe('paginate', () => {
  it('clamps the page into [1, pageCount]', () => {
    expect(paginate(64, 1, 8)).toEqual({ page: 1, pageCount: 8, skip: 0, take: 8 })
    expect(paginate(64, 99, 8)).toMatchObject({ page: 8, skip: 56 })
    expect(paginate(64, 0, 8)).toMatchObject({ page: 1 })
    expect(paginate(0, 3, 16)).toEqual({ page: 1, pageCount: 1, skip: 0, take: 16 })
  })
})
