// @vitest-environment node
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { MetricPoint } from '../../src/api/types.ts'
import { METRIC_KEYS } from '../../src/lib/node-metrics.ts'
import { FleetDb, RANGE_MS, SERIES_POINTS } from './db.ts'

const point = (t: number, gpuUtil: number): MetricPoint => {
  const p = { t } as MetricPoint
  for (const k of METRIC_KEYS) p[k] = null
  p.gpuUtil = gpuUtil
  return p
}

describe('FleetDb', () => {
  it('buckets raw samples into a fixed-length series with gaps as null', () => {
    const db = new FleetDb(':memory:')
    const now = 1_800_000_000_000
    const step = RANGE_MS['15m'] / SERIES_POINTS
    const end = Math.floor(now / step) * step
    db.addSample('spark-01', point(end - 1000, 40))
    db.addSample('spark-01', point(end - 2000, 60))
    db.addSample('spark-02', point(end - 1000, 99))
    const s = db.series('spark-01', '15m', now)
    expect(s).toHaveLength(SERIES_POINTS)
    expect(s[SERIES_POINTS - 2].gpuUtil).toBe(50)
    expect(s[0].gpuUtil).toBeNull()
    expect(s[0].memUsedGB).toBeNull()
  })

  it('serves 7d from minute rollups', () => {
    const db = new FleetDb(':memory:')
    const now = 1_800_000_000_000
    db.addSample('spark-01', point(now - 3 * 60_000 + 5_000, 10))
    db.addSample('spark-01', point(now - 3 * 60_000 + 15_000, 30))
    db.rollup(now)
    const s = db.series('spark-01', '7d', now)
    expect(s.some((p) => p.gpuUtil === 20)).toBe(true)
  })

  it('carries each step’s lowest and highest reading, through the minute rollup too', () => {
    const db = new FleetDb(':memory:')
    const now = 1_800_000_000_000
    db.addSample('spark-01', point(now - 3 * 60_000 + 5_000, 10))
    db.addSample('spark-01', point(now - 3 * 60_000 + 15_000, 30))
    db.addSample('spark-01', point(now - 3 * 60_000 + 25_000, 98))
    db.rollup(now)
    for (const range of ['1h', '7d'] as const) {
      const s = db.series('spark-01', range, now)
      expect(s.find((p) => p.gpuUtil !== null)).toMatchObject({ gpuUtil: 46, gpuUtilLo: 10, gpuUtilHi: 98 })
      expect(s[0]).toMatchObject({ gpuUtil: null, gpuUtilLo: null, gpuUtilHi: null })
      // no band where the parts are stacked
      expect(s[0]).not.toHaveProperty('cpuUserHi')
    }
  })

  it('adds the band columns to a database from before them, and reads its old minutes as their average', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'fleetdb-')), 'fleet.db')
    const now = 1_800_000_000_000
    const old = new DatabaseSync(file)
    old.exec(`CREATE TABLE minutes (node TEXT NOT NULL, t INTEGER NOT NULL, ${METRIC_KEYS.map((k) => `${k} REAL`).join(', ')}, PRIMARY KEY (node, t))`)
    old.prepare('INSERT INTO minutes (node, t, gpuUtil) VALUES (?, ?, ?)').run('spark-01', now - 2 * 86_400_000, 55)
    old.close()
    const db = new FleetDb(file)
    db.addSample('spark-01', point(now - 60_000, 70))
    db.rollup(now)
    const s = db.series('spark-01', '7d', now).filter((p) => p.gpuUtil !== null)
    expect(s.map((p) => [p.gpuUtil, p.gpuUtilLo, p.gpuUtilHi])).toEqual([[55, 55, 55], [70, 70, 70]])
    db.close()
    // a second start finds the columns there
    new FleetDb(file).close()
  })

  it('keeps key/value state and activity newest first', () => {
    const db = new FleetDb(':memory:')
    db.set('drained:spark-01', '1')
    expect(db.get('drained:spark-01')).toBe('1')
    db.set('drained:spark-01', null)
    expect(db.get('drained:spark-01')).toBeNull()
    db.addActivity('reboot', 'first', 'spark-01', 1)
    db.addActivity('drain', 'second', null, 2)
    expect(db.activity().map((a) => a.text)).toEqual(['second', 'first'])
  })

  describe('temperatures side by side', () => {
    const now = 1_800_000_000_000
    const reading = (t: number, gpuTempC: number | null, gpuPowerW: number | null = null): MetricPoint => ({ ...point(t, 0), gpuTempC, gpuPowerW })

    it('puts every node on the same steps, with its average, highest reading and power over the range', () => {
      const db = new FleetDb(':memory:')
      const step = RANGE_MS['15m'] / SERIES_POINTS
      const end = Math.floor(now / step) * step
      for (const [t, c, w] of [[-4000, 60, 30], [-3000, 62, 32], [-2000, 64, 34]] as const) db.addSample('spark-01', reading(end + t, c, w))
      db.addSample('spark-01', reading(end + 1000, 90, 60))
      db.addSample('spark-02', reading(end - 2000, 41))
      const r = db.temperatures(['spark-02', 'spark-01', 'spark-03'], '15m', now)
      expect(r.t).toHaveLength(SERIES_POINTS)
      expect(r.t.at(-1)).toBe(end)
      expect(r.nodes.map((n) => n.id)).toEqual(['spark-02', 'spark-01', 'spark-03'])
      // three readings in one step and one in the next: the average counts readings, not steps
      expect(r.nodes[1].steps.slice(-3)).toEqual([null, 62, 90])
      expect(r.nodes[1]).toMatchObject({ avg: 69, high: 90, powerW: 39 })
      expect(r.nodes[0]).toMatchObject({ avg: 41, high: 41, powerW: null })
      expect(r.nodes[2]).toMatchObject({ avg: null, high: null, powerW: null })
      expect(r.nodes[2].steps.every((v) => v === null)).toBe(true)
    })

    it('reads long ranges from the minutes, keeping a short peak as the highest reading', () => {
      const db = new FleetDb(':memory:')
      for (const [s, c] of [[5, 60], [15, 60], [25, 90]] as const) db.addSample('spark-01', reading(now - 10 * 60_000 + s * 1000, c, 40))
      // a sample without a temperature doesn't count as one
      db.addSample('spark-01', reading(now - 10 * 60_000 + 35_000, null, 5))
      db.rollup(now)
      db.db.exec('DELETE FROM samples')
      for (const range of ['6h', '24h', '7d'] as const) {
        const [n] = db.temperatures(['spark-01'], range, now).nodes
        expect(n.steps.filter((v) => v !== null)).toEqual([70])
        expect(n).toMatchObject({ avg: 70, high: 90 })
      }
      expect(db.temperatures(['spark-01'], '1h', now).nodes[0].avg).toBeNull()
    })

    it('reads minutes from before the highest readings were kept as their average', () => {
      const db = new FleetDb(':memory:')
      db.addSample('spark-01', reading(now - 10 * 60_000, 60))
      db.rollup(now)
      db.db.exec('UPDATE minutes SET gpuTempC_hi = NULL')
      expect(db.temperatures(['spark-01'], '24h', now).nodes[0]).toMatchObject({ avg: 60, high: 60 })
    })
  })
})
