import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ActivityEvent, ActivityKind, CoolingPoint, FleetTemps, MetricKey, MetricPoint, TimeRange } from '../../src/api/types.ts'
import { BAND_KEYS, METRIC_KEYS } from '../../src/lib/node-metrics.ts'

export const SERIES_POINTS = 120
export const RANGE_MS: Record<TimeRange, number> = {
  '15m': 15 * 60_000,
  '1h': 3_600_000,
  '6h': 6 * 3_600_000,
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
}
const RAW_KEEP_MS = 86_400_000
const MINUTE_KEEP_MS = 30 * 86_400_000
const MINUTE = 60_000

const round1 = (v: number | null): number | null => (v === null ? null : Math.round(v * 10) / 10)

/** the cooling history's rows: one per fan per sample; the rack fan's is RACK_ROW */
const RACK_ROW = 'rack'

/**
 * Fleet state on the SparkMan host: metric history (raw 2 s samples for a day, minute averages with their lowest and
 * highest readings for 30 days), cooling history (averages only), small key/value state (drained nodes) and the
 * activity feed.
 */
export class FleetDb {
  readonly db: DatabaseSync
  private insertSample
  private insertCooling
  private lastRollup = 0
  private lastCoolingRollup = 0

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    const cols = METRIC_KEYS.map((k) => `${k} REAL`).join(', ')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS samples (node TEXT NOT NULL, t INTEGER NOT NULL, ${cols});
      CREATE INDEX IF NOT EXISTS samples_node_t ON samples (node, t);
      CREATE TABLE IF NOT EXISTS minutes (node TEXT NOT NULL, t INTEGER NOT NULL, ${cols}, PRIMARY KEY (node, t));
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, node TEXT);
      -- per fan (fan-1..3, and the rack fan as 'rack'): duty %, rpm, temp (a front fan's hottest box °C, rack air °C)
      -- and node (the box that hottest reading came from; null for the rack fan)
      CREATE TABLE IF NOT EXISTS cooling_samples (t INTEGER NOT NULL, fan TEXT NOT NULL, duty REAL, rpm REAL, temp REAL, node TEXT);
      CREATE INDEX IF NOT EXISTS cooling_samples_t ON cooling_samples (t);
      CREATE TABLE IF NOT EXISTS cooling_minutes (t INTEGER NOT NULL, fan TEXT NOT NULL, duty REAL, rpm REAL, temp REAL, node TEXT, PRIMARY KEY (fan, t));
      CREATE INDEX IF NOT EXISTS cooling_minutes_t ON cooling_minutes (t);
    `)
    // `minutes` from before the bands existed: add their columns (older minutes keep null, read as the average)
    const have = new Set((this.db.prepare('PRAGMA table_info(minutes)').all() as { name: string }[]).map((c) => c.name))
    for (const k of BAND_KEYS) for (const c of [`${k}_lo`, `${k}_hi`]) if (!have.has(c)) this.db.exec(`ALTER TABLE minutes ADD COLUMN ${c} REAL`)
    this.insertSample = this.db.prepare(`INSERT INTO samples (node, t, ${METRIC_KEYS.join(', ')}) VALUES (?, ?, ${METRIC_KEYS.map(() => '?').join(', ')})`)
    this.insertCooling = this.db.prepare('INSERT INTO cooling_samples (t, fan, duty, rpm, temp, node) VALUES (?, ?, ?, ?, ?, ?)')
  }

  /** One cooling sample: a row per front fan, and one for the rack fan when the point has it. */
  addCoolingPoint(p: CoolingPoint): void {
    const t = Math.round(p.t)
    this.db.exec('BEGIN')
    try {
      for (const fan of Object.keys(p.duty)) this.insertCooling.run(t, fan, p.duty[fan], p.rpm[fan] ?? null, p.zoneTempC[fan] ?? null, p.zoneNode?.[fan] ?? null)
      if (p.rack) this.insertCooling.run(t, RACK_ROW, p.rack.duty, p.rack.rpm, p.rack.tempC, null)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    if (p.t - this.lastCoolingRollup >= MINUTE) this.rollupCooling(p.t)
  }

  /** Average finished minutes of cooling into `cooling_minutes` (the node: the hottest reading's), then trim both. */
  rollupCooling(now: number): void {
    const upTo = Math.floor(now / MINUTE) * MINUTE
    const from = Math.max(this.lastCoolingRollup, upTo - RAW_KEEP_MS)
    this.db.prepare(
      `INSERT OR REPLACE INTO cooling_minutes (t, fan, duty, rpm, temp, node)
       SELECT m, fan, avg(duty), avg(rpm), avg(temp),
         (SELECT s2.node FROM cooling_samples s2 WHERE s2.fan = s.fan AND s2.t >= m AND s2.t < m + ${MINUTE} AND s2.temp IS NOT NULL ORDER BY s2.temp DESC LIMIT 1)
       FROM (SELECT (t / ${MINUTE}) * ${MINUTE} AS m, fan, duty, rpm, temp FROM cooling_samples WHERE t >= ? AND t < ?) s
       GROUP BY m, fan`,
    ).run(from, upTo)
    this.db.prepare('DELETE FROM cooling_samples WHERE t < ?').run(now - RAW_KEEP_MS)
    this.db.prepare('DELETE FROM cooling_minutes WHERE t < ?').run(now - MINUTE_KEEP_MS)
    this.lastCoolingRollup = upTo
  }

  /** SERIES_POINTS step-aligned cooling points ending at `now` (bucket averages); buckets with no sample are left out. */
  coolingSeries(range: TimeRange, now: number): CoolingPoint[] {
    const step = RANGE_MS[range] / SERIES_POINTS
    const end = Math.floor(now / step) * step
    const start = end - (SERIES_POINTS - 1) * step
    const table = RANGE_MS[range] > RAW_KEEP_MS / 2 ? 'cooling_minutes' : 'cooling_samples'
    const rows = this.db
      .prepare(
        `SELECT CAST((t - ?) / ? AS INTEGER) AS b, fan, avg(duty) AS duty, avg(rpm) AS rpm, avg(temp) AS temp
         FROM ${table} WHERE t >= ? AND t < ? GROUP BY b, fan`,
      )
      .all(start, step, start, end + step) as { b: number; fan: string; duty: number | null; rpm: number | null; temp: number | null }[]
    // SQLite takes a bare column from the row that max() picked: the node behind each bucket's hottest reading
    const nodes = this.db
      .prepare(`SELECT CAST((t - ?) / ? AS INTEGER) AS b, fan, node, max(temp) AS hot FROM ${table} WHERE t >= ? AND t < ? AND temp IS NOT NULL AND node IS NOT NULL GROUP BY b, fan`)
      .all(start, step, start, end + step) as { b: number; fan: string; node: string }[]
    const nodeOf = new Map(nodes.map((r) => [`${r.b}|${r.fan}`, r.node]))
    const points = new Map<number, CoolingPoint>()
    for (const r of rows) {
      const b = Number(r.b)
      let p = points.get(b)
      if (!p) points.set(b, (p = { t: start + b * step, duty: {}, rpm: {}, zoneTempC: {}, zoneNode: {} }))
      if (r.fan === RACK_ROW) {
        if (r.duty !== null && r.rpm !== null) p.rack = { duty: Math.round(r.duty), rpm: Math.round(r.rpm), tempC: r.temp === null ? null : Math.round(r.temp * 100) / 100 }
      } else {
        p.duty[r.fan] = Math.round(r.duty ?? 0)
        p.rpm[r.fan] = Math.round(r.rpm ?? 0)
        p.zoneTempC[r.fan] = r.temp === null ? null : Math.round(r.temp * 10) / 10
        p.zoneNode![r.fan] = nodeOf.get(`${b}|${r.fan}`) ?? null
      }
    }
    return [...points.keys()].sort((a, b) => a - b).map((b) => points.get(b)!)
  }

  addSample(node: string, p: MetricPoint): void {
    this.insertSample.run(node, Math.round(p.t), ...METRIC_KEYS.map((k) => p[k]))
    if (p.t - this.lastRollup >= MINUTE) this.rollup(p.t)
  }

  /** Average finished minutes into `minutes` (with their lowest and highest readings), then trim both tables. */
  rollup(now: number): void {
    const upTo = Math.floor(now / MINUTE) * MINUTE
    const from = Math.max(this.lastRollup, upTo - RAW_KEEP_MS)
    const cols = [...METRIC_KEYS, ...BAND_KEYS.flatMap((k) => [`${k}_lo`, `${k}_hi`])]
    const values = [...METRIC_KEYS.map((k) => `avg(${k})`), ...BAND_KEYS.flatMap((k) => [`min(${k})`, `max(${k})`])]
    this.db.prepare(
      `INSERT OR REPLACE INTO minutes (node, t, ${cols.join(', ')})
       SELECT node, (t / ${MINUTE}) * ${MINUTE} AS m, ${values.join(', ')} FROM samples WHERE t >= ? AND t < ? GROUP BY node, m`,
    ).run(from, upTo)
    this.db.prepare('DELETE FROM samples WHERE t < ?').run(now - RAW_KEEP_MS)
    this.db.prepare('DELETE FROM minutes WHERE t < ?').run(now - MINUTE_KEEP_MS)
    this.lastRollup = upTo
  }

  /**
   * SERIES_POINTS step-aligned points ending at `now`; null where the node reported nothing. Each value is the step's
   * average; the BAND_KEYS also carry its lowest and highest reading.
   */
  series(node: string, range: TimeRange, now: number): MetricPoint[] {
    const step = RANGE_MS[range] / SERIES_POINTS
    const end = Math.floor(now / step) * step
    const start = end - (SERIES_POINTS - 1) * step
    const minutes = RANGE_MS[range] > RAW_KEEP_MS / 2
    // a minute from before the bands existed has only its average to go by
    const band = (k: MetricKey) => (minutes ? `min(coalesce(${k}_lo, ${k})) AS ${k}Lo, max(coalesce(${k}_hi, ${k})) AS ${k}Hi` : `min(${k}) AS ${k}Lo, max(${k}) AS ${k}Hi`)
    const rows = this.db
      .prepare(
        `SELECT CAST((t - ?) / ? AS INTEGER) AS b, ${METRIC_KEYS.map((k) => `avg(${k}) AS ${k}`).join(', ')}, ${BAND_KEYS.map(band).join(', ')}
         FROM ${minutes ? 'minutes' : 'samples'} WHERE node = ? AND t >= ? AND t < ? GROUP BY b`,
      )
      .all(start, step, node, start, end + step) as Record<string, number | null>[]
    const byBucket = new Map(rows.map((r) => [Number(r.b), r]))
    return Array.from({ length: SERIES_POINTS }, (_, i) => {
      const r = byBucket.get(i)
      const p = { t: start + i * step } as MetricPoint
      for (const k of METRIC_KEYS) p[k] = r ? (r[k] ?? null) : null
      for (const k of BAND_KEYS) {
        p[`${k}Lo`] = r?.[`${k}Lo`] ?? null
        p[`${k}Hi`] = r?.[`${k}Hi`] ?? null
      }
      return p
    })
  }

  /**
   * The GPU temperatures of several nodes on the same SERIES_POINTS steps ending at `now`. Steps of a minute or more are
   * read from the minute averages: 6 h of raw samples of a dozen nodes take over 100 ms, their minutes 2 ms.
   */
  temperatures(nodes: string[], range: TimeRange, now: number): FleetTemps {
    const step = RANGE_MS[range] / SERIES_POINTS
    const end = Math.floor(now / step) * step
    const start = end - (SERIES_POINTS - 1) * step
    const minutes = step >= MINUTE
    const read = this.db.prepare(
      `SELECT CAST((t - ?) / ? AS INTEGER) AS b, count(gpuTempC) AS n, avg(gpuTempC) AS temp, avg(gpuPowerW) AS power,
         max(${minutes ? 'coalesce(gpuTempC_hi, gpuTempC)' : 'gpuTempC'}) AS high
       FROM ${minutes ? 'minutes' : 'samples'} WHERE node = ? AND t >= ? AND t < ? AND gpuTempC IS NOT NULL GROUP BY b`,
    )
    return {
      t: Array.from({ length: SERIES_POINTS }, (_, i) => start + i * step),
      nodes: nodes.map((id) => {
        const rows = read.all(start, step, id, start, end + step) as { b: number; n: number; temp: number; power: number | null; high: number }[]
        const steps: (number | null)[] = Array.from({ length: SERIES_POINTS }, () => null)
        for (const r of rows) steps[Number(r.b)] = round1(r.temp)
        // over the range every reading counts the same, however many its step holds
        const mean = (key: 'temp' | 'power') => {
          const has = rows.filter((r) => r[key] !== null)
          return has.length ? has.reduce((a, r) => a + r[key]! * r.n, 0) / has.reduce((a, r) => a + r.n, 0) : null
        }
        return { id, steps, avg: round1(mean('temp')), high: rows.length ? round1(Math.max(...rows.map((r) => r.high))) : null, powerW: round1(mean('power')) }
      }),
    }
  }

  get(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined
    return row?.value ?? null
  }

  set(key: string, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM kv WHERE key = ?').run(key)
    else this.db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(key, value)
  }

  addActivity(kind: ActivityKind, text: string, nodeId: string | null, ts = Date.now()): void {
    this.db.prepare('INSERT INTO activity (ts, kind, text, node) VALUES (?, ?, ?, ?)').run(ts, kind, text, nodeId)
  }

  activity(limit = 50): ActivityEvent[] {
    const rows = this.db.prepare('SELECT id, ts, kind, text, node FROM activity ORDER BY ts DESC, id DESC LIMIT ?').all(limit) as {
      id: number; ts: number; kind: ActivityKind; text: string; node: string | null
    }[]
    return rows.map((r) => ({ id: `act-${r.id}`, ts: r.ts, kind: r.kind, text: r.text, nodeId: r.node }))
  }

  close(): void {
    this.db.close()
  }
}
