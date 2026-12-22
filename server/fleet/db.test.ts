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
})
