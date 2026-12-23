// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { parseMetrics } from './engine-metrics.ts'
import { EngineStats, readEngine, type EngineReading } from './engine-stats.ts'

// shortened from live engines
const POOLED = `
tensorfold:requests_running 4
tensorfold:num_requests_running 4
tensorfold:requests_waiting 2
tensorfold:prompt_tokens_total 1000
tensorfold:prompt_tokens_cached_total 940
tensorfold:prefix_cache_hits_total 940
tensorfold:generation_tokens_total 500
tensorfold:generation_tokens_running 60
tensorfold:mtp_drafted_total 400
tensorfold:mtp_accepted_total 260
tensorfold:spec_decode_num_draft_tokens_total 400
tensorfold:spec_decode_num_accepted_tokens_total 260
tensorfold:time_to_first_token_seconds_sum 30.5
tensorfold:time_to_first_token_seconds_count 10
tensorfold:request_latency_seconds_count 10
tensorfold:client_disconnections_total 3
tensorfold:preemptions_total 1
tensorfold:lanes 4
tensorfold:kv_cache_usage_ratio{pool="0"} 0.25
tensorfold:kv_cache_usage_ratio{pool="1"} 0.02
tensorfold:kv_pool_capacity_tokens{pool="main"} 3000
tensorfold:kv_pool_available_tokens{pool="main"} 2100
tensorfold:kv_pool_reclaimable_tokens{pool="main"} 300
tensorfold:request_failures_total{reason="backend_round"} 1
tensorfold:request_failures_total{reason="lane_memory_alone"} 1
tensorfold:request_refusals_total{reason="engine_busy"} 0
`
const LANES = `
tensorfold:requests_running 4
tensorfold:lanes 4
tensorfold:kv_cache_usage_ratio{pool="0"} 0.40
tensorfold:kv_cache_usage_ratio{pool="1"} 0.10
tensorfold:kv_cache_usage_ratio{pool="2"} 0.06
tensorfold:kv_cache_usage_ratio{pool="3"} 0.04
tensorfold:kv_cache_usage_perc{stream="0"} 0.40
`
const VLLM = `
vllm:num_requests_running{engine="0",model_name="m"} 8.0
vllm:num_requests_waiting{engine="0",model_name="m"} 0.0
vllm:kv_cache_usage_perc{engine="0",model_name="m"} 0.37
vllm:prompt_tokens_total{engine="0",model_name="m"} 100.0
vllm:prefix_cache_hits_total{engine="0",model_name="m"} 90.0
vllm:generation_tokens_total{engine="0",model_name="m"} 50.0
vllm:request_success_total{engine="0",finished_reason="stop",model_name="m"} 6.0
vllm:request_success_total{engine="0",finished_reason="abort",model_name="m"} 2.0
vllm:request_success_total{engine="0",finished_reason="error",model_name="m"} 1.0
`

describe('readEngine', () => {
  const read = (text: string) => readEngine(parseMetrics(text))!

  it('reads TensorFold once per value, whichever names repeat it, and leaves evictable pages out of the KV share', () => {
    expect(read(POOLED)).toEqual({
      running: 4, waiting: 2, background: null, kv: 0.2, generated: 560,
      counters: { prompt: 1000, cached: 940, drafted: 400, accepted: 260, ttft_sum: 30.5, ttft_count: 10, requests: 10, failed: 2, refused: 0, client_left: 3, preempted: 1 },
    })
  })

  it('counts only clients’ requests where TensorFold also queues tasks of its own', () => {
    const open = (n: number) => `tensorfold:http_requests_active{route="chat_completions"} ${n}\ntensorfold:http_requests_active{route="other"} 0\n`
    const queue = (running: number, waiting: number) => `tensorfold:requests_running ${running}\ntensorfold:requests_waiting ${waiting}\n`
    // a live server after a benchmark: no request open, and still preparing the next turns of finished chats
    expect(read(`${open(0)}${queue(1, 23)}tensorfold:preemptions_total 86\ntensorfold:requests_requeued_total 0\n`)).toMatchObject({
      running: 0, waiting: 0, background: 24, counters: { preempted: 0 },
    })
    // one request, alone on the engine
    expect(read(open(1) + queue(1, 23))).toMatchObject({ running: 1, waiting: 0, background: 23 })
    // more requests than lanes: two really wait, in front of the server's own tasks
    expect(read(open(6) + queue(4, 3002))).toMatchObject({ running: 4, waiting: 2, background: 3000 })
    // a request that lost its lane for memory is still counted as preempted
    expect(read(`${open(6)}${queue(4, 2)}tensorfold:preemptions_total 90\ntensorfold:requests_requeued_total 4\n`)).toMatchObject({ running: 4, waiting: 2, background: 0, counters: { preempted: 4 } })
    // versions that don't publish the open requests: as they report it
    expect(read(queue(4, 9))).toMatchObject({ running: 4, waiting: 9, background: null })
  })

  it('takes the share of every lane’s window where an engine has no pool', () => {
    expect(read(LANES).kv).toBeCloseTo(0.15)
  })

  it('reads vLLM, where an abort is the client leaving, and says null for what it doesn’t publish', () => {
    expect(read(VLLM)).toMatchObject({ running: 8, waiting: 0, kv: 0.37, generated: 50, counters: { requests: 9, client_left: 2, failed: 1, drafted: null, ttft_sum: null, preempted: null } })
  })

  it('is null for a body with nothing it knows', () => {
    expect(readEngine(parseMetrics('process_cpu_seconds_total 12\n'))).toBeNull()
  })
})

const reading = (over: Partial<Omit<EngineReading, 'counters'>> & { counters?: Partial<EngineReading['counters']> } = {}): EngineReading => ({
  running: 1, waiting: 0, background: null, kv: 0.1, generated: 0, ...over,
  counters: { prompt: 0, cached: 0, drafted: null, accepted: null, ttft_sum: 0, ttft_count: 0, requests: 0, failed: 0, refused: 0, client_left: 0, preempted: 0, ...over.counters },
})
// on a slot (and a 1 h step) boundary
const T0 = 1_800_000_000_000
const make = () => new EngineStats(new DatabaseSync(':memory:'))
const at = (s: EngineStats, t: number, now = T0 + 60_000) => s.history('d', '1h', now).points.find((p) => p.t === t)!

describe('EngineStats', () => {
  it('stores rises between readings, with a step’s average, lowest and highest', () => {
    const s = make()
    s.record('d', T0, reading({ generated: 1000, counters: { prompt: 5000, cached: 4000 } }))
    s.record('d', T0 + 15_000, reading({ running: 3, waiting: 10, kv: 0.3, generated: 1300, counters: { prompt: 6000, cached: 4900, ttft_sum: 6, ttft_count: 2, requests: 2, client_left: 1 } }))
    s.record('d', T0 + 30_000, reading({ running: 5, waiting: 4, kv: 0.5, generated: 2800, counters: { prompt: 6000, cached: 4900, ttft_sum: 6, ttft_count: 2, requests: 2, client_left: 1 } }))
    // the first reading is only a baseline for the counts, but its gauges count
    expect(at(s, T0)).toMatchObject({ tokensPerSec: 20, tokensPerSecLo: 20, tokensPerSecHi: 20, running: 2, runningLo: 1, runningHi: 3, waiting: 5, waitingHi: 10, cacheHitPct: 90, ttftSec: 3, clientLeft: 1, failed: 0, draftAcceptPct: null })
    expect(at(s, T0).kvPct).toBeCloseTo(20)
    // no prompt in this step: no share to take, not 0 %
    expect(at(s, T0 + 30_000)).toMatchObject({ tokensPerSec: 100, running: 5, cacheHitPct: null, ttftSec: null, clientLeft: 0 })
    expect(s.history('d', '1h', T0 + 60_000)).toMatchObject({ since: T0, totals: { requests: 2, promptTokens: 1000, cachedTokens: 900, generatedTokens: 1800, cacheHitPct: 90, ttftSec: 3, clientLeft: 1, draftedTokens: null, draftAcceptPct: null } })
  })

  it('tells idle (zeros) from not serving (nothing)', () => {
    const s = make()
    s.record('d', T0, reading({ running: 0 }))
    s.record('d', T0 + 15_000, reading({ running: 0 }))
    expect(at(s, T0)).toMatchObject({ tokensPerSec: 0, running: 0 })
    expect(at(s, T0 - 30_000)).toMatchObject({ tokensPerSec: null, running: null, failed: null })
    s.record('d', T0 + 30_000, null)
    expect(s.latest('d')).toBeNull()
    expect(at(s, T0 + 30_000).running).toBeNull()
  })

  it('counts from zero after an engine restart, and never negative when a running request goes away', () => {
    const s = make()
    s.record('d', T0, reading({ generated: 9000, counters: { prompt: 9000, requests: 50 } }))
    s.record('d', T0 + 15_000, reading({ generated: 150, counters: { prompt: 300, requests: 1 } }))
    expect(at(s, T0)).toMatchObject({ tokensPerSec: 10 })
    expect(s.history('d', '1h', T0 + 60_000).totals).toMatchObject({ promptTokens: 300, requests: 1, generatedTokens: 150 })
    // the client left: its running tokens drop out of the sum while the finished counts stand still
    s.record('d', T0 + 30_000, reading({ generated: 90, counters: { prompt: 300, requests: 1 } }))
    expect(at(s, T0 + 30_000)).toMatchObject({ tokensPerSec: 0 })
  })

  it('takes no rate over a couple of seconds or a long silence, and loses no counts to either', () => {
    const s = make()
    s.record('d', T0, reading({ generated: 0 }))
    s.record('d', T0 + 1_000, reading({ running: 7, generated: 500, counters: { requests: 1 } }))
    expect(s.latest('d')?.running).toBe(7)
    s.record('d', T0 + 10_000, reading({ generated: 1000, counters: { requests: 2 } }))
    expect(at(s, T0)).toMatchObject({ tokensPerSec: 100, tokensPerSecHi: 100 })
    s.record('d', T0 + 600_000, reading({ generated: 61_000, counters: { requests: 9 } }))
    expect(at(s, T0 + 600_000, T0 + 660_000)).toMatchObject({ tokensPerSec: null, running: 1 })
    expect(s.history('d', '1h', T0 + 660_000).totals).toMatchObject({ requests: 9, generatedTokens: 61_000 })
  })

  it('keeps each step’s extremes on the longer ranges and forgets gone deployments’ baselines', () => {
    const s = make()
    const day = 86_400_000
    for (let i = 0; i <= 40; i++) s.record('d', T0 + i * 15_000, reading({ waiting: i === 20 ? 900 : 0, generated: i * 150 }))
    const p = s.history('d', '24h', T0 + 40 * 15_000).points.filter((x) => x.waiting !== null)
    expect(Math.max(...p.map((x) => x.waitingHi!))).toBe(900)
    expect(p.at(-1)!.tokensPerSec).toBeCloseTo(10)
    expect(s.history('d', '7d', T0 + day).points).toHaveLength(120)
    s.keep(new Set())
    expect(s.latest('d')).toBeNull()
    s.record('d', T0 + day, reading({ generated: 5 }))
    expect(s.history('d', '1h', T0 + day).totals.generatedTokens).toBe(0)
  })
})
