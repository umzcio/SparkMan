// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CoolingPoint } from '../../src/api/types.ts'
import { FleetDb } from './db.ts'

const MIN = 60_000
const T0 = 1_800_000_000_000 - (1_800_000_000_000 % MIN) // a minute boundary

const point = (t: number, duty: number, over: Partial<CoolingPoint> = {}): CoolingPoint => ({
  t,
  duty: { 'fan-1': duty, 'fan-2': duty, 'fan-3': duty },
  rpm: { 'fan-1': duty * 10, 'fan-2': duty * 10, 'fan-3': duty * 10 },
  zoneTempC: { 'fan-1': 50, 'fan-2': null, 'fan-3': 40 },
  zoneNode: { 'fan-1': 'box-a', 'fan-2': null, 'fan-3': 'box-c' },
  rack: { duty: 30, rpm: 1000, tempC: 24.5 },
  ...over,
})
const count = (db: FleetDb, table: string) => (db.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n

let dir: string | null = null
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

describe('FleetDb cooling history', () => {
  it('keeps points across a reopen of the db file', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-cooling-'))
    const file = path.join(dir, 'fleet.db')
    const a = new FleetDb(file)
    for (let i = 0; i < 30; i++) a.addCoolingPoint(point(T0 + i * 2000, 40))
    a.close()
    const b = new FleetDb(file)
    const s = b.coolingSeries('15m', T0 + 60_000)
    expect(s.length).toBeGreaterThan(0)
    expect(s.at(-1)).toMatchObject({ duty: { 'fan-1': 40, 'fan-3': 40 }, zoneTempC: { 'fan-1': 50, 'fan-2': null }, zoneNode: { 'fan-1': 'box-a' }, rack: { duty: 30, rpm: 1000, tempC: 24.5 } })
    b.close()
  })

  it('leaves the rack fan out where the point had none (old firmware, Pico gone)', () => {
    const db = new FleetDb(':memory:')
    db.addCoolingPoint(point(T0, 40, { rack: undefined }))
    expect(db.coolingSeries('15m', T0 + 10_000).at(-1)!.rack).toBeUndefined()
  })

  it('rolls finished minutes up into averages, the node from the hottest reading', () => {
    const db = new FleetDb(':memory:')
    db.addCoolingPoint(point(T0 + 1000, 20, { zoneTempC: { 'fan-1': 60, 'fan-2': null, 'fan-3': 40 }, zoneNode: { 'fan-1': 'box-hot', 'fan-2': null, 'fan-3': 'box-c' } }))
    db.addCoolingPoint(point(T0 + 3000, 40, { rack: { duty: 50, rpm: 2000, tempC: 25.5 } }))
    db.addCoolingPoint(point(T0 + MIN + 1000, 90)) // the next minute: rolls the first one up
    const row = db.db.prepare("SELECT duty, rpm, temp, node FROM cooling_minutes WHERE fan = 'fan-1' AND t = ?").get(T0) as { duty: number; rpm: number; temp: number; node: string }
    expect({ ...row }).toEqual({ duty: 30, rpm: 300, temp: 55, node: 'box-hot' })
    const rack = db.db.prepare("SELECT duty, rpm, temp FROM cooling_minutes WHERE fan = 'rack' AND t = ?").get(T0) as { duty: number; rpm: number; temp: number }
    expect({ ...rack }).toEqual({ duty: 40, rpm: 1500, temp: 25 })
    // long ranges read the minutes
    const week = db.coolingSeries('7d', T0 + 2 * MIN)
    expect(week.at(-1)?.duty['fan-1']).toBe(30)
    expect(week.at(-1)?.rack).toEqual({ duty: 40, rpm: 1500, tempC: 25 })
  })

  it('prunes raw samples after a day and minutes after 30 days', () => {
    const db = new FleetDb(':memory:')
    db.addCoolingPoint(point(T0 - 2 * 86_400_000, 40))
    db.db.prepare("INSERT INTO cooling_minutes (t, fan, duty, rpm, temp, node) VALUES (?, 'fan-1', 1, 1, 1, NULL)").run(T0 - 31 * 86_400_000)
    db.db.prepare("INSERT INTO cooling_minutes (t, fan, duty, rpm, temp, node) VALUES (?, 'fan-1', 1, 1, 1, NULL)").run(T0 - 29 * 86_400_000)
    db.addCoolingPoint(point(T0, 40))
    db.rollupCooling(T0 + MIN)
    expect((db.db.prepare('SELECT min(t) AS t FROM cooling_samples').get() as { t: number }).t).toBe(T0)
    expect(count(db, 'cooling_minutes')).toBeGreaterThan(0)
    expect((db.db.prepare('SELECT min(t) AS t FROM cooling_minutes').get() as { t: number }).t).toBe(T0 - 29 * 86_400_000)
  })
})
