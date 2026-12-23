import { describe, expect, it } from 'vitest'
import type { DriveHealth, StorageScan } from '@/api/types'
import { errorsText, healthNotes, poolOk, poolWord, poweredText, scanText } from './format'

const NOW = new Date(2026, 11, 22, 12).getTime()
const HOUR = 3_600_000

describe('storage wording', () => {
  it('calls a pool that lost data what it is, though ZFS says ONLINE', () => {
    expect([poolOk({ state: 'ONLINE', dataErrors: 0 }), poolWord({ state: 'ONLINE', dataErrors: 0 })]).toEqual([true, 'Healthy'])
    expect([poolOk({ state: 'ONLINE', dataErrors: 2 }), poolWord({ state: 'ONLINE', dataErrors: 2 })]).toEqual([false, 'Data lost'])
    expect(poolWord({ state: 'DEGRADED', dataErrors: 0 })).toBe('Degraded')
  })

  it('lists only the errors there are', () => {
    expect(errorsText({ read: 0, write: 0, checksum: 0 })).toBe('')
    expect(errorsText({ read: 7, write: 0, checksum: 1234 })).toBe('7 read, 1,234 checksum')
  })

  it('says how old a drive is in days, months or years', () => {
    expect([732, 6118, 30_111].map(poweredText)).toEqual(['31 days', '8 months', '3.4 years'])
  })

  it('adds what SMART says beyond its verdict, bad news marked', () => {
    const h: DriveHealth = { passed: true, tempC: 30, maxTempC: 60, poweredOnHours: 1, reallocated: 0, unreadable: 0, linkErrors: 0, wornPct: null, readAt: NOW }
    expect(healthNotes(h)).toEqual([])
    expect(healthNotes({ ...h, unreadable: 1, reallocated: 212, linkErrors: 99, wornPct: 3 }).map((n) => [n.text, n.bad])).toEqual([['1 sector unreadable', true], ['212 sectors replaced', false], ['99 CRC errors', false], ['3% worn', false]])
  })

  it('tells the last scrub from a running one, a rebuild and none', () => {
    const scan = (s: Partial<StorageScan>) => scanText({ kind: 'scrub', state: 'finished', startedAt: NOW - 30 * HOUR, endedAt: NOW - 26 * HOUR, errors: 0, ...s }, NOW)
    expect(scan({})).toEqual({ label: 'Last scrub', value: '1d ago', hint: 'Dec 21, 10:00, no errors, took 4h 0m', tone: 'default' })
    expect(scan({ errors: 3 })).toMatchObject({ hint: 'Dec 21, 10:00, 3 errors it couldn’t repair, took 4h 0m', tone: 'error' })
    expect(scan({ state: 'canceled' })).toMatchObject({ label: 'Last scrub', hint: 'Canceled Dec 21, 10:00', tone: 'warn' })
    expect(scan({ kind: 'resilver', state: 'running', endedAt: undefined, percent: 34.4, leftMs: 4.75 * HOUR })).toEqual({ label: 'Rebuild running', value: '34%', hint: 'about 4h 45m left, no errors so far', tone: 'brand' })
    expect(scan({ state: 'running', endedAt: undefined, percent: 0.4 })).toMatchObject({ label: 'Scrub running', value: '0.4%', hint: 'no estimate yet, no errors so far' })
    expect(scan({ state: 'paused', endedAt: undefined, percent: 50 })).toMatchObject({ label: 'Scrub paused', hint: 'paused, no errors so far' })
    expect(scanText(null, NOW)).toMatchObject({ label: 'Last scrub', value: 'Never' })
  })
})
