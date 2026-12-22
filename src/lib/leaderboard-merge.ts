import type {
  BenchResultRecord, GateId, LbBuild, LbHosts, LbInterval, LbMeasure, LbSpeedId, LbTestId, LbTestInfo, LbTestScore,
} from '../api/types.ts'
import { qualityVersionLabel } from './bench.ts'

/**
 * How stored results fold into leaderboard rows. Pure (no I/O): the server uses it on the real store, and the
 * simulator on its own results, so both show a run the same way.
 */

/** The Tier 2 tests of suite 2026.11-2 (public facts about the suite, not site data). */
export const TIER2_TESTS: LbTestInfo[] = [
  { id: 'gpqa', label: 'GPQA Diamond', short: 'GPQA', items: '198 questions', category: 'reasoning' },
  { id: 'mmlu_pro', label: 'MMLU-Pro (fixed 700)', short: 'MMLU-P', items: '700 questions', category: 'reasoning' },
  { id: 'aime2025', label: 'AIME 2025', short: 'AIME', items: '30 problems × 4 samples', category: 'reasoning' },
  { id: 'ifeval', label: 'IFEval (prompt, strict)', short: 'IFEval', items: '541 prompts', category: 'instruction' },
  { id: 'livebench_coding', label: 'LiveBench coding', short: 'LiveB', items: '128 problems', category: 'coding' },
  { id: 'bfcl_live', label: 'BFCL live multiple', short: 'BFCL-L', items: '200 cases', category: 'tools' },
  { id: 'bfcl_multi_turn', label: 'BFCL multi-turn base', short: 'BFCL-M', items: '100 cases', category: 'tools' },
  { id: 'ruler', label: 'RULER-style long context (32K, 128K)', short: 'RULER', items: '80 cases', category: 'long' },
]
export const CATEGORIES: Record<'reasoning' | 'coding' | 'tools' | 'overall', LbTestId[]> = {
  reasoning: ['gpqa', 'mmlu_pro', 'aime2025'],
  coding: ['livebench_coding'],
  tools: ['bfcl_live', 'bfcl_multi_turn'],
  overall: ['gpqa', 'mmlu_pro', 'aime2025', 'ifeval', 'livebench_coding', 'bfcl_live', 'bfcl_multi_turn', 'ruler'],
}
export const DEFAULT_SUITE = '2026.11-2'

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Tier 2 categories from test scores: the mean of the tests, the interval from their standard errors combined. */
export function categories(tests: Partial<Record<LbTestId, LbTestScore>>): Partial<Record<keyof typeof CATEGORIES, LbInterval>> {
  const out: Partial<Record<keyof typeof CATEGORIES, LbInterval>> = {}
  for (const [c, ts] of Object.entries(CATEGORIES) as [keyof typeof CATEGORIES, LbTestId[]][]) {
    if (!ts.every((t) => tests[t])) continue
    const xs = ts.map((t) => tests[t]!)
    const mean = xs.reduce((a, x) => a + x.mean, 0) / xs.length
    const se = Math.sqrt(xs.reduce((a, x) => a + ((x.hi - x.lo) / 3.92) ** 2, 0)) / xs.length
    const r4 = (v: number) => Math.round(v * 10_000) / 10_000
    out[c] = { mean: r4(mean), lo: r4(mean - 1.96 * se), hi: r4(mean + 1.96 * se), n: xs.reduce((a, x) => a + x.n, 0) }
  }
  return out
}

/** Every speed figure the leaderboard shows, in the order it shows them. */
export const SPEED_IDS: LbSpeedId[] = ['decode1', 'decode2', 'decode4', 'prose1', 'prose2', 'prose4', 'prefill8k', 'ttft']

/** What the speed suite stores. The leaderboard shows code at T=0 and prose at T=1, totals over streams. */
export interface SpeedSuiteResult {
  decode: { temperature: number; workload: string; streams: number; tokS: number; perStream: number; reps: number[] }[]
  prefill: { size: number; tokS: number; ttftS: number; prompt: number; cached: number }[]
  coherence?: Record<string, string>
}
export interface GateResultData {
  gate: GateId
  status: 'pass' | 'fail' | 'error' | 'unverifiable'
  detail: string
}

const sourceOf = (r: BenchResultRecord) => ({ file: `SparkMan result ${r.id}`, where: r.suiteRunId ? `suite run ${r.suiteRunId}` : r.kind })
const settingsLine = (r: BenchResultRecord, what: string) =>
  `${what}. ${r.settings.engine}${r.settings.engineCommit ? ` ${r.settings.engineCommit}` : ''} on ${r.settings.hosts.length} Spark${r.settings.hosts.length > 1 ? 's' : ''}${r.settings.tp ? `, TP${r.settings.tp}` : ''}; ${r.settings.workload}; ${r.settings.client}`

function emptyBuild(r: BenchResultRecord): LbBuild {
  const b = r.build
  return {
    id: b.id, name: b.name, baseModel: b.baseModel, family: b.baseModel, origin: b.origin, quant: b.quant, quantDetail: '', engine: b.engine,
    engineCommit: r.settings.engineCommit, sparks: b.sparks, streams: r.settings.streams, measured: null, firstMeasured: null,
    tier2: { tests: {}, categories: {} }, speed: {}, quick: {}, extra: [], history: [], links: [], notes: [], org: b.org ?? null,
    ran: { t2First: null, t2Last: null, speedFirst: null, speedLast: null },
  }
}

/** Fold stored results into the builds: the newest result of each part wins; every result joins the history. */
export function mergeResults(seedBuilds: LbBuild[], results: BenchResultRecord[]): LbBuild[] {
  const builds = new Map(seedBuilds.map((b) => [b.id, structuredClone(b)]))
  for (const r of [...results].sort((a, b) => a.finishedAt - b.finishedAt)) {
    const b = builds.get(r.build.id) ?? emptyBuild(r)
    builds.set(b.id, b)
    const date = day(r.finishedAt)
    const src = sourceOf(r)
    b.results = [r.id, ...(b.results ?? [])]
    let what = ''
    let result: string | undefined
    if (r.kind === 'speed') {
      const s = r.result as unknown as SpeedSuiteResult
      const dec = (n: number, workload = 'code', temperature = 0) => s.decode.find((d) => d.temperature === temperature && d.workload === workload && d.streams === n)
      const set = (k: LbSpeedId, m: LbMeasure | null) => {
        if (m) b.speed[k] = m
      }
      for (const [k, n, workload, t] of [['decode1', 1, 'code', 0], ['decode2', 2, 'code', 0], ['decode4', 4, 'code', 0], ['prose1', 1, 'prose', 1], ['prose2', 2, 'prose', 1], ['prose4', 4, 'prose', 1]] as const) {
        const d = dec(n, workload, t)
        set(k, d ? { value: round2(d.tokS), unit: 'tok/s', date, source: src, settings: settingsLine(r, `${n} stream${n > 1 ? 's' : ''}, ${workload} workload, total, T=${t}, median of ${d.reps.length}`) } : null)
      }
      const p8 = s.prefill.find((p) => p.size === 8192)
      set('prefill8k', p8 ? { value: round2(p8.tokS), unit: 'tok/s', date, source: src, settings: settingsLine(r, `cold prefill, ${p8.prompt} prompt tokens, nonce first`) } : null)
      set('ttft', p8 ? { value: Math.round(p8.ttftS * 1000), unit: 'ms', date, source: src, settings: settingsLine(r, `time to first token, ${p8.prompt} prompt tokens, cold`) } : null)
      b.ran.speedFirst = b.ran.speedFirst && b.ran.speedFirst < date ? b.ran.speedFirst : date
      b.ran.speedLast = date
      what = 'Speed suite'
      const d1 = dec(1)
      result = d1 ? `decode 1× ${round2(d1.tokS)} tok/s` : undefined
    } else if (r.kind === 'gate') {
      const g = r.result as unknown as GateResultData
      b.gates = { ...(b.gates ?? {}), [g.gate]: { status: g.status, detail: g.detail, date, source: src } }
      what = `Gate ${g.gate}`
      result = g.status
    } else if (r.kind === 'quality') {
      const q = r.result as { overall?: number | null; suiteVersion?: number; scoringVersion?: number; items?: number }
      if (typeof q.overall === 'number') b.quick.quality = { value: q.overall, unit: '%', date, source: src, n: q.items, settings: settingsLine(r, `sparkDash quality ${qualityVersionLabel(q)}`) }
      what = 'Quick quality'
      result = typeof q.overall === 'number' ? `${q.overall}%` : undefined
    } else if (r.kind === 'tool-eval') {
      const t = r.result as { score?: number | null; scenarios?: number }
      if (typeof t.score === 'number') b.quick.toolEval = { value: t.score, unit: '/100', date, source: src, n: t.scenarios, settings: settingsLine(r, 'tool-eval-bench, full suite') }
      what = 'Tool eval'
      result = typeof t.score === 'number' ? `${t.score}` : undefined
    } else if (r.kind === 'tier2') {
      const t = r.result as { test: LbTestId; score: LbTestScore }
      b.tier2.tests[t.test] = { ...t.score, source: t.score.source ?? src }
      b.tier2.categories = categories(b.tier2.tests)
      b.ran.t2First = b.ran.t2First && b.ran.t2First < date ? b.ran.t2First : date
      b.ran.t2Last = date
      what = `ZR Eval Suite: ${TIER2_TESTS.find((x) => x.id === t.test)?.short ?? t.test}`
      result = `${(t.score.mean * 100).toFixed(1)}`
    } else if (r.kind === 'load') {
      const l = r.result as { held: number | null; rule: string; tokS: number | null; powerW: number | null; tokPerJ: number | null }
      b.load = { held: l.held, rule: l.rule, tokS: l.tokS, powerW: l.powerW, tokPerJ: l.tokPerJ, date, source: src }
      what = 'Load sweep'
      result = l.held === null ? 'no level held' : `held ${l.held} streams`
    }
    b.history = [...b.history, { date, what, ...(result ? { result } : {}), source: src }]
    b.measured = !b.measured || b.measured < date ? date : b.measured
    b.firstMeasured = b.firstMeasured && b.firstMeasured < date ? b.firstMeasured : date
    // hosts: the run record names them
    const h: LbHosts = b.hosts ?? { hosts: [], groups: [] }
    for (const n of r.settings.hosts) if (!h.hosts.includes(n)) h.hosts.push(n)
    if (r.kind === 'tier2') {
      const test = (r.result as { test: LbTestId }).test
      h.tier2 = { ...(h.tier2 ?? {}), [test]: { hosts: r.settings.hosts, sources: [src.file], complete: true } }
    }
    if (r.kind === 'speed') {
      h.speed = Object.fromEntries(SPEED_IDS.filter((k) => b.speed[k]?.source.file === src.file).map((k) => [k, { hosts: r.settings.hosts, source: src.file }]))
    }
    b.hosts = h
  }
  return [...builds.values()]
}

const round2 = (v: number) => Math.round(v * 100) / 100

