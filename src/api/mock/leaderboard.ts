import { TIER2_TESTS, mergeResults } from '@/lib/leaderboard-merge'
import type { BenchResultRecord, LbBuild, LbHosts, LbInterval, LbTestId, LbTestScore, Leaderboard } from '../types'
import { noise } from './rng'

/**
 * The simulator's leaderboard: made-up builds of public models with deterministic numbers, so the page, its tests
 * and its screenshots run with no site data. Shaped exactly like the server's GET /fleet/leaderboard.
 */

const N: Record<LbTestId, number> = { gpqa: 198, mmlu_pro: 700, aime2025: 30, ifeval: 541, livebench_coding: 128, bfcl_live: 200, bfcl_multi_turn: 100, ruler: 80 }
const CATS = {
  reasoning: ['gpqa', 'mmlu_pro', 'aime2025'],
  coding: ['livebench_coding'],
  tools: ['bfcl_live', 'bfcl_multi_turn'],
  overall: ['gpqa', 'mmlu_pro', 'aime2025', 'ifeval', 'livebench_coding', 'bfcl_live', 'bfcl_multi_turn', 'ruler'],
} as const

export const MOCK_GROUPS: Record<string, string[]> = {
  ring: ['spark-01', 'spark-02', 'spark-03'],
  pair: ['dell-01', 'dell-02'],
  quad: ['gx10-01', 'gx10-02', 'gx10-03', 'gx10-04'],
}
export const MOCK_GROUP_LABELS: Record<string, string> = { ring: 'ring', pair: 'Dell pair', quad: 'GX10 switch' }

interface Spec {
  id: string
  name: string
  baseModel: string
  org: { id: string | null; name: string }
  origin: 'ours' | 'community'
  recipeBy?: string
  quant: string
  engine: string
  sparks: number
  hosts: string[]
  /** quality level 0..1 and decode tok/s at one stream */
  q: number
  tokS: number
  /** tests measured (all when absent) */
  tests?: LbTestId[]
  date: string
}

const SPECS: Spec[] = [
  { id: 'gpt-oss-120b-1x', name: 'gpt-oss 120B 1×', baseModel: 'gpt-oss 120B', org: { id: 'openai', name: 'OpenAI' }, origin: 'community', recipeBy: 'upstream', quant: 'MXFP4', engine: 'vLLM', sparks: 1, hosts: ['spark-04'], q: 0.79, tokS: 52.4, date: '2026-12-02' },
  { id: 'gpt-oss-120b-2x', name: 'gpt-oss 120B 2×', baseModel: 'gpt-oss 120B', org: { id: 'openai', name: 'OpenAI' }, origin: 'ours', quant: 'MXFP4', engine: 'vLLM', sparks: 2, hosts: ['dell-01', 'dell-02'], q: 0.795, tokS: 71.8, date: '2026-12-09' },
  { id: 'qwen3-235b-2x', name: 'Qwen3 235B A22B 2×', baseModel: 'Qwen3 235B A22B', org: { id: 'Qwen', name: 'Qwen' }, origin: 'ours', quant: 'NVFP4', engine: 'SGLang', sparks: 2, hosts: ['dell-01', 'dell-02'], q: 0.82, tokS: 24.6, date: '2026-12-11' },
  { id: 'qwen3-235b-4x', name: 'Qwen3 235B A22B 4×', baseModel: 'Qwen3 235B A22B', org: { id: 'Qwen', name: 'Qwen' }, origin: 'ours', quant: 'NVFP4', engine: 'vLLM', sparks: 4, hosts: ['gx10-01', 'gx10-02', 'gx10-03', 'gx10-04'], q: 0.825, tokS: 38.9, date: '2026-12-14' },
  { id: 'deepseek-v31-4x', name: 'DeepSeek V3.1 4×', baseModel: 'DeepSeek V3.1', org: { id: 'deepseek-ai', name: 'DeepSeek' }, origin: 'community', recipeBy: 'a public recipe', quant: 'NVFP4', engine: 'SGLang', sparks: 4, hosts: ['gx10-01', 'gx10-02', 'gx10-03', 'gx10-04'], q: 0.84, tokS: 17.2, tests: ['gpqa', 'mmlu_pro', 'aime2025', 'ifeval', 'livebench_coding'], date: '2026-12-15' },
  { id: 'qwen3-coder-30b-1x', name: 'Qwen3 Coder 30B A3B 1×', baseModel: 'Qwen3 Coder 30B A3B', org: { id: 'Qwen', name: 'Qwen' }, origin: 'community', recipeBy: 'upstream', quant: 'Q4_K_M', engine: 'llama.cpp', sparks: 1, hosts: ['spark-01'], q: 0.66, tokS: 88.1, date: '2026-11-28' },
  { id: 'nemotron-nano-9b-1x', name: 'Nemotron Nano 9B v2 1×', baseModel: 'Nemotron Nano 9B v2', org: { id: 'nvidia', name: 'NVIDIA' }, origin: 'ours', quant: 'BF16', engine: 'vLLM', sparks: 1, hosts: ['spark-02'], q: 0.61, tokS: 41.3, date: '2026-11-20' },
  { id: 'mistral-small-32-1x', name: 'Mistral Small 3.2 24B 1×', baseModel: 'Mistral Small 3.2 24B', org: { id: 'mistralai', name: 'Mistral AI' }, origin: 'community', recipeBy: 'upstream', quant: 'FP8', engine: 'vLLM', sparks: 1, hosts: ['spark-03'], q: 0.63, tokS: 33.7, tests: [], date: '2026-11-18' },
]

const r4 = (v: number) => Math.round(v * 10_000) / 10_000
const offset: Record<LbTestId, number> = { gpqa: -0.02, mmlu_pro: 0.03, aime2025: -0.06, ifeval: 0.04, livebench_coding: -0.1, bfcl_live: 0.02, bfcl_multi_turn: -0.11, ruler: 0.0 }

function score(s: Spec, t: LbTestId): LbTestScore {
  const n = N[t]
  const mean = Math.min(0.98, Math.max(0.05, s.q + offset[t] + (noise(s.id, t) - 0.5) * 0.06))
  const se = Math.sqrt((mean * (1 - mean)) / n)
  return {
    mean: r4(mean), lo: r4(Math.max(0, mean - 1.96 * se)), hi: r4(Math.min(1, mean + 1.96 * se)), n, errored: 0, date: s.date, label: `${s.id}-t2`, suite: '2026.11-2',
    source: { file: `demo/results/${s.id}-t2/${t}.jsonl`, where: "mean of 'score' over items" }, scorer: 'rule-scored', judge: 'none', commit: null, image: null,
    started: `${s.date}T02:00`, completed: `${s.date}T09:30`,
  }
}

function cats(tests: Partial<Record<LbTestId, LbTestScore>>): Partial<Record<keyof typeof CATS, LbInterval>> {
  const out: Partial<Record<keyof typeof CATS, LbInterval>> = {}
  for (const [c, ts] of Object.entries(CATS) as [keyof typeof CATS, readonly LbTestId[]][]) {
    if (!ts.every((t) => tests[t])) continue
    const xs = ts.map((t) => tests[t]!)
    const mean = xs.reduce((a, x) => a + x.mean, 0) / xs.length
    const se = Math.sqrt(xs.reduce((a, x) => a + ((x.hi - x.lo) / 3.92) ** 2, 0)) / xs.length
    out[c] = { mean: r4(mean), lo: r4(mean - 1.96 * se), hi: r4(mean + 1.96 * se), n: xs.reduce((a, x) => a + x.n, 0) }
  }
  return out
}

function build(s: Spec): LbBuild {
  const ids = s.tests ?? (Object.keys(N) as LbTestId[])
  const tests = Object.fromEntries(ids.map((t) => [t, score(s, t)])) as Partial<Record<LbTestId, LbTestScore>>
  const src = { file: `demo/speed/${s.id}.txt`, where: 'speed suite' }
  const decode = (k: number, f: number, how = 'T=0, code') => ({
    value: Math.round(s.tokS * f * 10) / 10, unit: 'tok/s', date: s.date, source: src,
    settings: `${k} stream${k > 1 ? 's' : ''}, total. ${how} workload, distinct prompts, 256 tokens, median of 3; ${s.engine} on ${s.sparks} Spark${s.sparks > 1 ? 's' : ''}`,
  })
  // builds measured before the speed suite had prose at T=1 lack it, as on a real fleet
  const prose = s.date >= '2026-12-09' ? { prose1: decode(1, 0.62, 'T=1, prose'), prose2: decode(2, 1.09, 'T=1, prose'), prose4: decode(4, 1.8, 'T=1, prose') } : {}
  const hosts: LbHosts = {
    hosts: s.hosts,
    groups: Object.entries(MOCK_GROUPS).filter(([, ns]) => ns.some((n) => s.hosts.includes(n))).map(([g]) => g),
    tier2: Object.fromEntries(ids.map((t) => [t, { hosts: s.hosts, sources: [`demo/results/${s.id}-t2/manifest.json`], complete: true }])),
    speed: { decode1: { hosts: s.hosts, source: src.file } },
  }
  return {
    id: s.id, name: s.name, baseModel: s.baseModel, family: s.baseModel, origin: s.origin, recipeBy: s.recipeBy ?? null, quant: s.quant,
    quantDetail: `${s.quant} weights as released.`, engine: s.engine, engineCommit: null, engineDetail: null, sparks: s.sparks, streams: 4, sizeGiB: null,
    measured: s.date, firstMeasured: s.date,
    tier2: { tests, categories: cats(tests) },
    speed: {
      decode1: decode(1, 1), decode2: decode(2, 1.72), decode4: decode(4, 2.9), ...prose,
      prefill8k: { value: Math.round(s.tokS * 41), unit: 'tok/s', date: s.date, source: src, settings: `cold prefill, 8192 prompt tokens, nonce first; ${s.engine}` },
      ttft: { value: Math.round(8192 / (s.tokS * 41) * 1000), unit: 'ms', date: s.date, source: src, settings: 'time to first token at 8K, cold' },
    },
    quick: {},
    gates: { exact: { status: 'pass', detail: '5 prompts identical serial and concurrent', date: s.date, source: src }, needle: { status: 'pass', detail: 'passphrase found at depth 0.5', date: s.date, source: src } },
    extra: [], history: [{ date: s.date, what: ids.length ? 'ZR Eval Suite and speed suite' : 'Speed suite', source: src }], links: [], notes: [],
    org: { ...s.org, logo: null }, builderOrg: null, tp: s.sparks > 1 ? { tp: s.sparks, source: src } : null,
    ran: { t2First: ids.length ? s.date : null, t2Last: ids.length ? s.date : null, speedFirst: s.date, speedLast: s.date },
    hosts,
  }
}

/** Paired sign tests between every two builds that share a test (made up, but consistent with the scores). */
function pairs(builds: LbBuild[]): Leaderboard['pairs'] {
  const out: Leaderboard['pairs'] = {}
  for (const a of builds)
    for (const b of builds) {
      if (a.id >= b.id) continue
      const row: Leaderboard['pairs'][string] = {}
      for (const t of Object.keys(N) as LbTestId[]) {
        const x = a.tier2.tests[t]
        const y = b.tier2.tests[t]
        if (!x || !y) continue
        const differ = Math.round(N[t] * 0.18)
        const aw = Math.round(differ * (0.5 + (x.mean - y.mean) * 2.2))
        const k = Math.max(0, Math.min(differ, aw))
        const z = differ ? Math.abs(2 * k - differ) / Math.sqrt(differ) : 0
        row[t] = { p: r4(Math.min(1, Math.exp(-0.717 * z - 0.416 * z * z))), a_wins: k, b_wins: differ - k, matched: N[t] }
      }
      if (Object.keys(row).length) out[`${a.id}|${b.id}`] = row
    }
  return out
}

export function mockLeaderboard(results: BenchResultRecord[] = []): Leaderboard {
  const builds = mergeResults(SPECS.map(build), results)
  return {
    generated: '2026-12-16', lastMeasured: '2026-12-15', suite: '2026.11-2',
    method: { ci: '95% normal interval from item means', overall: 'unweighted mean of the 8 tests, only when all 8 are measured' },
    tests: TIER2_TESTS, builds, pairs: pairs(SPECS.map(build)), groups: MOCK_GROUPS, groupLabels: MOCK_GROUP_LABELS, resultCount: results.length, seedProblem: null,
  }
}
