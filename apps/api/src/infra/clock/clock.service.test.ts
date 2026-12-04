import type { Redis } from 'ioredis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../../config/env.js'
import { ClockService } from './clock.service.js'

function fakeRedis() {
  const store = new Map<string, string>()
  return {
    store,
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    set: vi.fn(async (k: string, v: string) => (store.set(k, v), 'OK')),
    del: vi.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
  }
}
const make = (env: Record<string, string>, redis = fakeRedis()) => ({ clock: new ClockService(loadConfig({ MEDIA_PROXY_SECRET: 'x'.repeat(20), ...env }), redis as unknown as Redis), redis })
const FIGMA = Date.parse('2025-11-21T15:40:00.000Z')

afterEach(() => {
  vi.useRealTimers()
})

describe('ClockService', () => {
  it('fixed: pinned at CLOCK_NOW, frozen, today in the workspace zone', () => {
    const { clock } = make({ CLOCK_MODE: 'fixed' })
    expect(clock.nowMs()).toBe(FIGMA)
    expect(clock.today('America/New_York')).toBe('2025-11-21')
    expect(clock.today('Asia/Tokyo')).toBe('2025-11-22')
    expect(clock.info('America/New_York')).toEqual({ now: '2025-11-21T15:40:00.000Z', nowMs: FIGMA, today: '2025-11-21', timeZone: 'America/New_York', mode: 'fixed', frozen: true })
  })

  it('system: real time', () => {
    vi.useFakeTimers({ now: new Date('2030-01-02T03:04:05Z') })
    const { clock } = make({ CLOCK_MODE: 'system' })
    expect(clock.now().toISOString()).toBe('2030-01-02T03:04:05.000Z')
    expect(clock.info('UTC').frozen).toBe(false)
  })

  it('offset: starts at CLOCK_NOW and ticks', () => {
    vi.useFakeTimers({ now: new Date('2030-01-01T00:00:00Z') })
    const { clock } = make({ CLOCK_MODE: 'offset' })
    expect(clock.nowMs()).toBe(FIGMA)
    vi.advanceTimersByTime(90_000)
    expect(clock.nowMs()).toBe(FIGMA + 90_000)
  })

  it('set() overrides (persisted to Redis), reset() restores', async () => {
    const { clock, redis } = make({ CLOCK_MODE: 'fixed' })
    await clock.set({ now: new Date('2025-11-22T09:00:00Z') })
    expect(clock.now().toISOString()).toBe('2025-11-22T09:00:00.000Z')
    expect(JSON.parse(redis.store.get('clock:override')!)).toMatchObject({ mode: 'fixed', nowMs: Date.parse('2025-11-22T09:00:00Z') })
    await clock.reset()
    expect(clock.nowMs()).toBe(FIGMA)
    expect(redis.store.has('clock:override')).toBe(false)
  })

  it('another process picks the override up from Redis', async () => {
    const shared = fakeRedis()
    const a = make({ CLOCK_MODE: 'fixed' }, shared).clock
    const b = make({ CLOCK_MODE: 'fixed' }, shared).clock
    await a.set({ now: new Date('2025-12-01T00:00:00Z'), mode: 'offset' })
    await b.sync()
    expect(b.mode()).toBe('offset')
    expect(b.nowMs()).toBeGreaterThanOrEqual(Date.parse('2025-12-01T00:00:00Z'))
  })

  it('refuses to move outside sandbox', async () => {
    const creds = { GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 'g', TIKTOK_CLIENT_KEY: 't', TIKTOK_CLIENT_SECRET: 't', META_APP_ID: 'm', META_APP_SECRET: 'm' }
    const { clock } = make({ ...creds, PROVIDER_MODE: 'live', CLOCK_MODE: 'system' })
    await expect(clock.set({ now: new Date() })).rejects.toThrow(/sandbox/)
  })
})
