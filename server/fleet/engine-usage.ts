/**
 * Traffic as the engines count it, so Usage includes requests that went straight to an engine and never through
 * the gateway (a script calling a head's port, a benchmark harness). Each engine sample's counter deltas are
 * added up per 30 s slot and deployment; usageReport() subtracts what the gateway logged for the same deployment.
 */
import type { DatabaseSync } from 'node:sqlite'
import { first, parseMetrics, type Metrics } from './engine-metrics.ts'

export interface EngineCounts {
  /** all prompt tokens, cached ones included */
  prompt: number
  cached: number
  generated: number
  /** finished requests */
  requests: number
}

/**
 * Prometheus names per field, one list per engine (all counters; summed over label sets). An engine that publishes
 * the same count under several names is read once, under the first name it has.
 */
const NAMES: Record<keyof EngineCounts, string[][]> = {
  prompt: [['vllm:prompt_tokens_total'], ['sglang:prompt_tokens_total'], ['tensorfold:prompt_tokens_total'], ['llamacpp:prompt_tokens_total']],
  cached: [
    ['vllm:prefix_cache_hits_total'], ['sglang:cached_tokens_total'],
    ['tensorfold:prompt_tokens_cached_total', 'tensorfold:prefix_cache_hits_total', 'tensorfold_health:cached_tokens_total'],
  ],
  generated: [['vllm:generation_tokens_total'], ['sglang:generation_tokens_total'], ['tensorfold:generation_tokens_total'], ['llamacpp:tokens_predicted_total']],
  requests: [['vllm:request_success_total'], ['sglang:num_requests_total'], ['tensorfold:request_latency_seconds_count']],
}

/** An engine's lifetime counts from a /metrics body, or null when it exposes none of them. */
export function engineCounts(metrics: string | Metrics): EngineCounts | null {
  const m = typeof metrics === 'string' ? parseMetrics(metrics) : metrics
  let seen = false
  const read = (names: string[][]) =>
    names.reduce((sum, aliases) => {
      const v = first(m, aliases)
      if (v !== null) seen = true
      return sum + (v ?? 0)
    }, 0)
  const c: EngineCounts = { prompt: read(NAMES.prompt), cached: read(NAMES.cached), generated: read(NAMES.generated), requests: read(NAMES.requests) }
  return seen ? c : null
}

export interface EngineUsageRow extends EngineCounts {
  /** start of the 30 s slot */
  t: number
  deploymentId: string
  model: string
}

/** the 1 h chart's step, and a divisor of the longer ranges' steps */
export const SLOT_MS = 30_000
/** as long as the gateway keeps its requests */
const KEEP_MS = 30 * 86_400_000
const FIELDS = ['prompt', 'cached', 'generated', 'requests'] as const

export class EngineUsage {
  private db: DatabaseSync
  private last = new Map<string, EngineCounts>()
  private busyAt: Map<string, number>
  private trimmed = 0

  constructor(db: DatabaseSync) {
    this.db = db
    db.exec(`CREATE TABLE IF NOT EXISTS engine_usage (
      slot INTEGER NOT NULL, deployment_id TEXT NOT NULL, model TEXT NOT NULL,
      prompt INTEGER NOT NULL, cached INTEGER NOT NULL, generated INTEGER NOT NULL, requests INTEGER NOT NULL,
      PRIMARY KEY (slot, deployment_id)
    )`)
    const busy = db.prepare('SELECT deployment_id AS id, max(slot) AS t FROM engine_usage WHERE requests > 0 OR generated > 0 GROUP BY deployment_id').all() as { id: string; t: number }[]
    this.busyAt = new Map(busy.map((r) => [r.id, r.t]))
  }

  /** when an engine last answered anyone, as far back as its counts are kept; null = not in that time */
  lastBusy(deploymentId: string): number | null {
    return this.busyAt.get(deploymentId) ?? null
  }

  /**
   * A reading of a deployment's lifetime counts. The first reading only sets the baseline (an engine's history
   * before SparkMan was watching isn't attributed to now); a counter that went backwards means the engine
   * restarted, and its new value is what it served since.
   */
  record(deploymentId: string, model: string, t: number, counts: EngineCounts | null): void {
    if (!counts) {
      this.last.delete(deploymentId)
      return
    }
    const prev = this.last.get(deploymentId)
    this.last.set(deploymentId, counts)
    if (!prev) return
    const restarted = FIELDS.some((f) => counts[f] < prev[f])
    const d = Object.fromEntries(FIELDS.map((f) => [f, Math.round(restarted ? counts[f] : counts[f] - prev[f])])) as unknown as EngineCounts
    if (!FIELDS.some((f) => d[f] > 0)) return
    if (d.requests > 0 || d.generated > 0) this.busyAt.set(deploymentId, t)
    this.db
      .prepare(`INSERT INTO engine_usage (slot, deployment_id, model, prompt, cached, generated, requests) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (slot, deployment_id) DO UPDATE SET model = excluded.model, prompt = prompt + excluded.prompt,
          cached = cached + excluded.cached, generated = generated + excluded.generated, requests = requests + excluded.requests`)
      .run(Math.floor(t / SLOT_MS) * SLOT_MS, deploymentId, model, d.prompt, Math.min(d.cached, d.prompt), d.generated, d.requests)
    if (t - this.trimmed > 3_600_000) {
      this.trimmed = t
      this.db.prepare('DELETE FROM engine_usage WHERE slot < ?').run(t - KEEP_MS)
    }
  }

  /** Forget deployments that are gone (their next reading starts a new baseline). */
  keep(ids: Set<string>): void {
    for (const id of this.last.keys()) if (!ids.has(id)) this.last.delete(id)
  }

  rows(from: number, to: number): EngineUsageRow[] {
    return (this.db
      .prepare('SELECT slot, deployment_id, model, prompt, cached, generated, requests FROM engine_usage WHERE slot >= ? AND slot < ? ORDER BY slot')
      .all(from, to) as Record<string, unknown>[]).map((r) => ({
      t: Number(r.slot), deploymentId: String(r.deployment_id), model: String(r.model),
      prompt: Number(r.prompt), cached: Number(r.cached), generated: Number(r.generated), requests: Number(r.requests),
    }))
  }
}
