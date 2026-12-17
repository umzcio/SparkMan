import { randomUUID } from 'node:crypto'
import type { BenchResultKind, BenchResultRecord } from '../../src/api/types.ts'
import type { FleetDb } from '../fleet/db.ts'

const KINDS: BenchResultKind[] = ['speed', 'gate', 'quality', 'tool-eval', 'tier2', 'load']
const BUILD_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/

/**
 * Results the full suite stores, one row per suite part (a speed suite, a gate, a Tier 2 test, ...). Each row carries
 * every setting the number was measured with; a row without them is refused, so nothing lands on the leaderboard
 * without its settings. Rows are never rewritten: a build keeps its whole history, and the leaderboard shows the
 * newest result of each part.
 */
export class ResultsStore {
  private db: FleetDb
  private changed: () => void

  constructor(db: FleetDb, changed: () => void = () => {}) {
    this.db = db
    this.changed = changed
    db.db.exec('CREATE TABLE IF NOT EXISTS bench_results (id TEXT PRIMARY KEY, build TEXT NOT NULL, kind TEXT NOT NULL, finished INTEGER NOT NULL, data TEXT NOT NULL)')
    db.db.exec('CREATE INDEX IF NOT EXISTS bench_results_build ON bench_results (build, finished)')
  }

  /** Check and store a result; returns it with its id. */
  add(input: Omit<BenchResultRecord, 'id'> & { id?: string }): BenchResultRecord {
    const problem = resultProblem(input)
    if (problem) throw new Error(problem)
    const rec: BenchResultRecord = { ...input, id: input.id ?? `res-${input.finishedAt.toString(36)}-${randomUUID().slice(0, 6)}` }
    this.db.db.prepare('INSERT INTO bench_results (id, build, kind, finished, data) VALUES (?, ?, ?, ?, ?)').run(rec.id, rec.build.id, rec.kind, rec.finishedAt, JSON.stringify(rec))
    this.changed()
    return rec
  }

  /** Every stored result, oldest first (optionally one build's). */
  list(buildId?: string): BenchResultRecord[] {
    const rows = (buildId
      ? this.db.db.prepare('SELECT data FROM bench_results WHERE build = ? ORDER BY finished, id').all(buildId)
      : this.db.db.prepare('SELECT data FROM bench_results ORDER BY finished, id').all()) as { data: string }[]
    return rows.map((r) => JSON.parse(r.data) as BenchResultRecord)
  }

  get(id: string): BenchResultRecord | null {
    const row = this.db.db.prepare('SELECT data FROM bench_results WHERE id = ?').get(id) as { data: string } | undefined
    return row ? (JSON.parse(row.data) as BenchResultRecord) : null
  }

  count(): number {
    return (this.db.db.prepare('SELECT COUNT(*) AS n FROM bench_results').get() as { n: number }).n
  }
}

/** Why a result can't be stored (null = it can). */
export function resultProblem(r: Partial<BenchResultRecord>): string | null {
  if (!r.build || typeof r.build !== 'object') return 'A result needs the build it belongs to'
  if (!BUILD_ID_RE.test(String(r.build.id ?? ''))) return 'Build id must be lowercase letters, digits, dot, dash or underscore (80 at most)'
  if (!String(r.build.name ?? '').trim()) return 'A result needs the build name'
  if (!Number.isInteger(r.build.sparks) || (r.build.sparks ?? 0) < 1) return 'A result needs how many Sparks the build runs on'
  if (!r.kind || !KINDS.includes(r.kind)) return `Unknown result kind ${String(r.kind)}`
  if (!Number.isFinite(r.startedAt) || !Number.isFinite(r.finishedAt) || (r.finishedAt ?? 0) < (r.startedAt ?? 0)) return 'A result needs its start and finish times'
  const s = r.settings
  if (!s || typeof s !== 'object') return 'A result needs the settings it was measured with'
  if (!Array.isArray(s.hosts) || s.hosts.length === 0 || !s.hosts.every((h) => typeof h === 'string' && h)) return 'A result needs the hosts it ran on'
  if (!String(s.model ?? '').trim()) return 'A result needs the served model name'
  if (!String(s.engine ?? '').trim()) return 'A result needs the engine'
  if (!String(s.workload ?? '').trim()) return 'A result needs its workload (what was sent)'
  if (!String(s.client ?? '').trim()) return 'A result needs the harness that measured it'
  if (!r.result || typeof r.result !== 'object') return 'A result needs its numbers'
  return null
}
