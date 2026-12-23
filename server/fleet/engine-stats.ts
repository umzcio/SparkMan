/**
 * Each deployment's history as its engine's own /metrics tells it: requests running and waiting, KV cache in use,
 * tokens per second, prompt cache hits, draft acceptance, time to first token, and requests that went wrong. One row
 * per deployment and 30 s slot, kept for 30 days. An idle engine has rows of zeros and one that isn't serving has none,
 * so the two look different; a value the engine doesn't publish is null, never 0.
 */
import type { DatabaseSync } from 'node:sqlite'
import type { DeploymentHistory, EngineKey, EnginePoint, EngineTotals, TimeRange } from '../../src/api/types.ts'
import { RANGE_MS, SERIES_POINTS } from './db.ts'
import { first, generatedTokens, type Metrics } from './engine-metrics.ts'

/** What an engine is doing right now. */
export interface EngineGauges {
  /** clients' requests; the server's own tasks are `background` */
  running: number | null
  waiting: number | null
  /** tasks of the server's own, running or queued behind the requests; null where it doesn't tell them apart */
  background: number | null
  /** share of the KV cache that requests hold, 0–1 */
  kv: number | null
}

/** Lifetime counts; null where the engine doesn't publish one. */
type Counter = 'prompt' | 'cached' | 'drafted' | 'accepted' | 'ttft_sum' | 'ttft_count' | 'requests' | 'failed' | 'refused' | 'client_left' | 'preempted'

export interface EngineReading extends EngineGauges {
  /** generated tokens so far, a running request's included where the engine says */
  generated: number | null
  counters: Record<Counter, number | null>
}

/** Names per count: one entry per engine, each a list of aliases read in order (never added together). */
const COUNTERS: Record<Counter, string[][]> = {
  prompt: [['vllm:prompt_tokens_total'], ['sglang:prompt_tokens_total'], ['tensorfold:prompt_tokens_total'], ['llamacpp:prompt_tokens_total']],
  cached: [['vllm:prefix_cache_hits_total'], ['sglang:cached_tokens_total'], ['tensorfold:prompt_tokens_cached_total', 'tensorfold:prefix_cache_hits_total']],
  drafted: [['vllm:spec_decode_num_draft_tokens_total'], ['tensorfold:mtp_drafted_total', 'tensorfold:spec_decode_num_draft_tokens_total']],
  accepted: [['vllm:spec_decode_num_accepted_tokens_total'], ['tensorfold:mtp_accepted_total', 'tensorfold:spec_decode_num_accepted_tokens_total']],
  ttft_sum: [['vllm:time_to_first_token_seconds_sum'], ['sglang:time_to_first_token_seconds_sum'], ['tensorfold:time_to_first_token_seconds_sum']],
  ttft_count: [['vllm:time_to_first_token_seconds_count'], ['sglang:time_to_first_token_seconds_count'], ['tensorfold:time_to_first_token_seconds_count']],
  requests: [['vllm:request_success_total'], ['sglang:num_requests_total'], ['tensorfold:request_latency_seconds_count']],
  // vLLM counts how each request ended; an abort is the client leaving (SGLang counts aborts too)
  failed: [['vllm:request_success_total|error'], ['tensorfold:request_failures_total']],
  refused: [['vllm:admission_rejections_total'], ['tensorfold:request_refusals_total']],
  client_left: [['vllm:request_success_total|abort'], ['sglang:num_aborted_requests_total'], ['tensorfold:client_disconnections_total']],
  // TensorFold's preemptions_total also counts its background tasks making room; requests_requeued_total is requests only
  preempted: [['vllm:num_preemptions_total'], ['sglang:num_retracted_requests_total'], ['tensorfold:requests_requeued_total', 'tensorfold:preemptions_total']],
}
const COUNTER_KEYS = Object.keys(COUNTERS) as Counter[]

/**
 * The KV cache requests hold, as a share of all of it. vLLM and SGLang say so. TensorFold either has one pool of pages
 * (count those that aren't free and that eviction can't free: pages only the prompt store holds make room by
 * themselves, and vLLM leaves the same ones out), or gives each lane a window of its own and reports how full each is.
 */
function kvShare(m: Metrics): number | null {
  const direct = first(m, ['vllm:kv_cache_usage_perc', 'vllm:gpu_cache_usage_perc', 'sglang:token_usage', 'llamacpp:kv_cache_usage_ratio'])
  if (direct !== null) return direct
  const capacity = m.get('tensorfold:kv_pool_capacity_tokens')
  const free = m.get('tensorfold:kv_pool_available_tokens')
  if (capacity && free !== undefined) return (capacity - free - (m.get('tensorfold:kv_pool_reclaimable_tokens') ?? 0)) / capacity
  const filled = first(m, ['tensorfold:kv_cache_usage_ratio', 'tensorfold:kv_cache_usage_perc'])
  const lanes = m.get('tensorfold:lanes')
  return filled !== null && lanes ? filled / lanes : null
}

/**
 * Requests running and waiting. TensorFold counts tasks of its own among them: once idle, it prepares the next turn of
 * every chat it has replied to, and a benchmark can leave thousands of those. The requests clients have open tell the two
 * apart: no more than those can be running, and no more than the rest of them can be waiting.
 */
function queue(m: Metrics): Pick<EngineGauges, 'running' | 'waiting' | 'background'> {
  const running = first(m, ['vllm:num_requests_running', 'sglang:num_running_reqs', 'tensorfold:requests_running', 'tensorfold:num_requests_running', 'llamacpp:requests_processing'])
  const waiting = first(m, ['vllm:num_requests_waiting', 'sglang:num_queue_reqs', 'tensorfold:requests_waiting', 'tensorfold:num_requests_waiting', 'llamacpp:requests_deferred'])
  const open = m.get('tensorfold:http_requests_active')
  if (open === undefined || running === null || waiting === null) return { running, waiting, background: null }
  const clientsRunning = Math.min(running, open)
  const clientsWaiting = Math.min(waiting, open - clientsRunning)
  return { running: clientsRunning, waiting: clientsWaiting, background: running + waiting - clientsRunning - clientsWaiting }
}

/** What an engine reports, or null when none of it is known here. */
export function readEngine(m: Metrics): EngineReading | null {
  const kv = kvShare(m)
  const counters = Object.fromEntries(
    COUNTER_KEYS.map((k) => {
      const found = COUNTERS[k].map((aliases) => first(m, aliases)).filter((v) => v !== null)
      return [k, found.length ? found.reduce((a, b) => a + b, 0) : null]
    }),
  ) as Record<Counter, number | null>
  const r: EngineReading = {
    ...queue(m),
    kv: kv === null ? null : Math.min(1, Math.max(0, kv)),
    generated: generatedTokens(m),
    counters,
  }
  return r.running !== null || r.generated !== null || r.counters.requests !== null ? r : null
}

/** a divisor of every range's step; the 1 h chart's step itself */
const SLOT_MS = 30_000
const KEEP_MS = 30 * 86_400_000
/** two readings closer than this (a refresh right after a start) are too short to take a rate over: the later one waits */
const MIN_SPAN_MS = 5_000
/** a longer silence than this between two readings says nothing about the rate in between */
const MAX_GAP_MS = 90_000

/** averaged per slot, with the lowest and highest reading */
const GAUGES = ['rate', 'running', 'waiting', 'kv'] as const
/** the UI's names for them, and what a stored value is multiplied by */
const GAUGE_KEY: Record<(typeof GAUGES)[number], [EngineKey, number]> = { rate: ['tokensPerSec', 1], running: ['running', 1], waiting: ['waiting', 1], kv: ['kvPct', 100] }

const GAUGE_COLS = GAUGES.flatMap((g) => [g, `${g}_lo`, `${g}_hi`])
const SUM_COLS = ['generated', ...COUNTER_KEYS]

export class EngineStats {
  private db: DatabaseSync
  /** the newest reading, and the one the next rise is counted from */
  private newest = new Map<string, EngineReading>()
  private base = new Map<string, { t: number; r: EngineReading }>()
  private trimmed = 0

  constructor(db: DatabaseSync) {
    this.db = db
    // rate_n / n: how many readings each average is over (a rate needs the reading before it)
    db.exec(`CREATE TABLE IF NOT EXISTS engine_stats (
      deployment_id TEXT NOT NULL, slot INTEGER NOT NULL, n INTEGER NOT NULL, rate_n INTEGER NOT NULL,
      ${[...GAUGE_COLS, ...SUM_COLS].map((c) => `${c} REAL`).join(', ')},
      PRIMARY KEY (deployment_id, slot)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS engine_stats_slot ON engine_stats (slot);`)
  }

  /** What the engine said last, or null while it isn't answering. */
  latest(id: string): EngineGauges | null {
    return this.newest.get(id) ?? null
  }

  /** Forget deployments that are gone (their next reading starts a new baseline). */
  keep(ids: Set<string>): void {
    for (const id of this.newest.keys()) if (!ids.has(id)) this.forget(id)
  }

  private forget(id: string): void {
    this.newest.delete(id)
    this.base.delete(id)
  }

  /**
   * A reading. Counts are stored as what they rose by since the reading before; the first one only sets the baseline.
   * A count that fell means the engine restarted, and its new value is what it did since.
   */
  record(id: string, t: number, r: EngineReading | null): void {
    if (!r) return this.forget(id)
    this.newest.set(id, r)
    const prev = this.base.get(id)
    if (prev && t - prev.t < MIN_SPAN_MS) return
    this.base.set(id, { t, r })
    const restarted = prev !== undefined && COUNTER_KEYS.some((k) => (r.counters[k] ?? Infinity) < (prev.r.counters[k] ?? 0))
    const rise = (now: number | null, before: number | null | undefined) => (now === null ? null : prev === undefined ? 0 : Math.max(0, restarted ? now : now - (before ?? now)))
    const generated = rise(r.generated, prev?.r.generated)
    const secs = prev && t - prev.t <= MAX_GAP_MS ? (t - prev.t) / 1000 : 0
    const gauges = { rate: generated === null || secs <= 0 ? null : generated / secs, running: r.running, waiting: r.waiting, kv: r.kv }
    const row: Record<string, number | null> = { generated }
    for (const g of GAUGES) row[g] = row[`${g}_lo`] = row[`${g}_hi`] = gauges[g]
    for (const k of COUNTER_KEYS) row[k] = rise(r.counters[k], prev?.r.counters[k])

    const cols = [...GAUGE_COLS, ...SUM_COLS]
    // a running average; null on one side leaves the other
    const avg = (g: string, n: string) => `${g} = CASE WHEN ${g} IS NULL THEN excluded.${g} WHEN excluded.${g} IS NULL THEN ${g} ELSE (${g} * ${n} + excluded.${g}) / (${n} + 1) END`
    const pick = (c: string, fn: 'min' | 'max') => `${c} = coalesce(${fn}(${c}, excluded.${c}), ${c}, excluded.${c})`
    this.db
      .prepare(
        `INSERT INTO engine_stats (deployment_id, slot, n, rate_n, ${cols.join(', ')}) VALUES (?, ?, 1, ?, ${cols.map(() => '?').join(', ')})
         ON CONFLICT (deployment_id, slot) DO UPDATE SET n = n + 1, rate_n = rate_n + excluded.rate_n,
           ${GAUGES.flatMap((g) => [avg(g, g === 'rate' ? 'rate_n' : 'n'), pick(`${g}_lo`, 'min'), pick(`${g}_hi`, 'max')]).join(', ')},
           ${SUM_COLS.map((c) => `${c} = CASE WHEN ${c} IS NULL THEN excluded.${c} ELSE ${c} + coalesce(excluded.${c}, 0) END`).join(', ')}`,
      )
      .run(id, Math.floor(t / SLOT_MS) * SLOT_MS, gauges.rate === null ? 0 : 1, ...cols.map((c) => row[c]))
    if (t - this.trimmed > 3_600_000) {
      this.trimmed = t
      this.db.prepare('DELETE FROM engine_stats WHERE slot < ?').run(t - KEEP_MS)
    }
  }

  /** SERIES_POINTS step-aligned points ending at `now` (null where it wasn't serving, or doesn't say), and the range's totals. */
  history(id: string, range: TimeRange, now: number): DeploymentHistory {
    const step = Math.max(SLOT_MS, RANGE_MS[range] / SERIES_POINTS)
    const count = RANGE_MS[range] / step
    const end = Math.floor(now / step) * step
    const start = end - (count - 1) * step
    const gauge = (g: (typeof GAUGES)[number]) => {
      const n = g === 'rate' ? 'rate_n' : 'n'
      return `sum(${g} * ${n}) / sum(CASE WHEN ${g} IS NULL THEN 0 ELSE ${n} END) AS ${g}, min(${g}_lo) AS ${g}_lo, max(${g}_hi) AS ${g}_hi`
    }
    const rows = this.db
      .prepare(
        `SELECT CAST((slot - ?) / ? AS INTEGER) AS b, ${GAUGES.map(gauge).join(', ')}, ${SUM_COLS.map((c) => `sum(${c}) AS ${c}`).join(', ')}
         FROM engine_stats WHERE deployment_id = ? AND slot >= ? AND slot < ? GROUP BY b`,
      )
      .all(start, step, id, start, end + step) as Record<string, number | null>[]
    const byStep = new Map(rows.map((r) => [Number(r.b), r]))
    const points = Array.from({ length: count }, (_, i) => toPoint(start + i * step, byStep.get(i)))
    const total = (c: string) => rows.reduce<number | null>((sum, r) => (r[c] === null ? sum : (sum ?? 0) + r[c]), null)
    return { deploymentId: id, since: this.since(id), points, totals: toTotals(total) }
  }

  /** Every deployment's tokens per second over the last hour, a value a minute; null where it wasn't read. */
  lastHour(now: number): Map<string, (number | null)[]> {
    const minute = (t: number) => Math.floor(t / 60_000)
    const rows = this.db.prepare('SELECT deployment_id AS id, slot, rate FROM engine_stats WHERE slot > ? AND slot <= ? AND rate IS NOT NULL').all(now - 3_600_000 - 60_000, now) as { id: string; slot: number; rate: number }[]
    // up to the newest reading of any: a minute that has only just begun has none yet, which is not a gap
    const newest = Math.max(...rows.map((r) => minute(r.slot)))
    const last = minute(now) - newest <= 1 ? newest : minute(now)
    const out = new Map<string, (number | null)[]>()
    for (const { id, slot, rate } of rows) {
      const i = 59 - (last - minute(slot))
      if (i < 0) continue
      const line = out.get(id) ?? Array<number | null>(60).fill(null)
      // a minute holds two slots
      line[i] = line[i] === null ? rate : (line[i] + rate) / 2
      out.set(id, line)
    }
    return out
  }

  /** the oldest slot kept for a deployment */
  private since(id: string): number | null {
    return (this.db.prepare('SELECT min(slot) AS t FROM engine_stats WHERE deployment_id = ?').get(id) as { t: number | null }).t
  }
}

const share = (part: number | null, whole: number | null) => (part === null || !whole ? null : Math.min(100, (part / whole) * 100))

function toPoint(t: number, r: Record<string, number | null> | undefined): EnginePoint {
  const v = (c: string) => r?.[c] ?? null
  const p = { t } as EnginePoint
  for (const g of GAUGES) {
    const [key, scale] = GAUGE_KEY[g]
    const scaled = (c: string) => (v(c) === null ? null : v(c)! * scale)
    Object.assign(p, { [key]: scaled(g), [`${key}Lo`]: scaled(`${g}_lo`), [`${key}Hi`]: scaled(`${g}_hi`) })
  }
  p.cacheHitPct = share(v('cached'), v('prompt'))
  p.draftAcceptPct = share(v('accepted'), v('drafted'))
  p.ttftSec = v('ttft_count') ? v('ttft_sum')! / v('ttft_count')! : null
  p.failed = v('failed')
  p.refused = v('refused')
  p.clientLeft = v('client_left')
  p.preempted = v('preempted')
  return p
}

function toTotals(sum: (c: string) => number | null): EngineTotals {
  const ttft = sum('ttft_count')
  return {
    requests: sum('requests'), promptTokens: sum('prompt'), cachedTokens: sum('cached'), generatedTokens: sum('generated'),
    cacheHitPct: share(sum('cached'), sum('prompt')), draftedTokens: sum('drafted'), draftAcceptPct: share(sum('accepted'), sum('drafted')),
    ttftSec: ttft ? sum('ttft_sum')! / ttft : null,
    failed: sum('failed'), refused: sum('refused'), clientLeft: sum('client_left'), preempted: sum('preempted'),
  }
}
