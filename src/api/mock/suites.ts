import { TIER2_TESTS } from '@/lib/leaderboard-merge'
import type { BenchResultKind, BenchResultRecord, LbTestId, StartSuiteInput, SuiteRun, SuiteStage, SuiteStageId, SuiteTarget } from '../types'
import { noise } from './rng'

/**
 * The simulator's "Run full suite": demo launchers with library models and a run whose stages advance on the clock,
 * storing results the way the server does, so the run view and the leaderboard can be tried with no fleet. One demo
 * build is broken on purpose: its replies change when requests overlap, so it fails the exact gate and Tier 2 never
 * starts (the negative control).
 */

interface DemoLauncher {
  id: string
  name: string
  nodeIds: string[]
  modelKey: string | null
  broken?: boolean
  /** decode tok/s at one stream and Tier 2 level, for made-up numbers */
  tokS: number
  q: number
}

const DEMO: DemoLauncher[] = [
  { id: 'demo-gptoss-a', name: 'gpt-oss 120B (demo, spark-04)', nodeIds: ['spark-04'], modelKey: 'OpenAI__hub__models--openai--gpt-oss-120b__snapshots__b5c939de8f754692c1647ca79fbf85e8c1e70f8a', tokS: 53, q: 0.79 },
  { id: 'demo-gptoss-b', name: 'gpt-oss 120B (demo, spark-06)', nodeIds: ['spark-06'], modelKey: 'OpenAI__hub__models--openai--gpt-oss-120b__snapshots__b5c939de8f754692c1647ca79fbf85e8c1e70f8a', tokS: 53, q: 0.79 },
  { id: 'demo-example-4x', name: 'Example 70B 4× (demo)', nodeIds: ['gx10-01', 'gx10-02', 'gx10-03', 'gx10-04'], modelKey: 'Example__example-70B-NVFP4', tokS: 31, q: 0.74 },
  { id: 'demo-broken', name: 'Example 70B 1×, unsafe flag (demo)', nodeIds: ['dell-01'], modelKey: 'Example__example-70B-NVFP4', broken: true, tokS: 19, q: 0.7 },
  { id: 'demo-scripts', name: 'Qwen3 8B (scripts only, demo)', nodeIds: ['spark-02'], modelKey: null, tokS: 90, q: 0.6 },
]

/** simulated seconds per stage */
const SECONDS: Record<SuiteStageId, number> = { prepare: 2, speed: 3, gates: 3, quality: 2, 'tool-eval': 2, load: 1, tier2: 5, cleanup: 1 }
const LABEL: Record<SuiteStageId, string> = {
  prepare: 'Copy, check and start', speed: 'Speed suite', gates: 'Gates: exact, reuse, needle', quality: 'Quick quality', 'tool-eval': 'Tool eval',
  load: 'Load (AIPerf)', tier2: 'ZR Eval Suite', cleanup: 'Stop and free the nodes',
}
const ORDER: SuiteStageId[] = ['prepare', 'speed', 'gates', 'quality', 'tool-eval', 'load', 'tier2', 'cleanup']

interface SimRun {
  run: SuiteRun
  demo: DemoLauncher
  /** stage → seconds from the run's start when it begins (null = not run) */
  plan: { id: SuiteStageId; start: number; end: number }[]
  stored: Set<SuiteStageId>
  cancelledAt: number | null
}

export class MockSuites {
  private runs: SimRun[] = []
  private now: () => number
  private addResult: (r: BenchResultRecord) => void
  private n = 0

  constructor(now: () => number, addResult: (r: BenchResultRecord) => void) {
    this.now = now
    this.addResult = addResult
  }

  private running(): SimRun[] {
    return this.runs.filter((r) => this.settle(r).status === 'running')
  }

  targets(): SuiteTarget[] {
    const busy = new Set(this.running().flatMap((r) => r.run.replicas.flatMap((x) => x.nodeIds)))
    return DEMO.map((d) => {
      const reps = DEMO.filter((x) => x.id === d.id || (d.modelKey && x.modelKey === d.modelKey && x.nodeIds.length === d.nodeIds.length && !x.broken === !d.broken))
      return {
        launcherId: d.id, name: d.name, nodeIds: d.nodeIds, modelKey: d.modelKey, state: d.nodeIds.some((n) => busy.has(n)) ? 'serving' : 'idle',
        replicas: [d, ...reps.filter((x) => x.id !== d.id)].map((x) => ({ launcherId: x.id, name: x.name, nodeIds: x.nodeIds, state: x.nodeIds.some((n) => busy.has(n)) ? ('serving' as const) : ('idle' as const), idle: !x.nodeIds.some((n) => busy.has(n)) })),
        problem: !d.modelKey ? 'No library model: set one in the launcher so the suite can copy and check it' : d.nodeIds.some((n) => busy.has(n)) ? 'A full suite is running on it' : null,
      }
    })
  }

  list(): SuiteRun[] {
    return this.runs.map((r) => this.settle(r)).sort((a, b) => b.startedAt - a.startedAt)
  }

  start(input: StartSuiteInput): SuiteRun {
    const t = this.targets().find((x) => x.launcherId === input.launcherId)
    if (!t) throw new Error('Launcher not found')
    if (t.problem) throw new Error(t.problem)
    if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(input.build?.id ?? '')) throw new Error('Build id must be lowercase letters, digits, dot, dash or underscore')
    if (!input.build.name?.trim()) throw new Error('Build name is required')
    const demo = DEMO.find((d) => d.id === t.launcherId)!
    const o = input.options ?? {}
    const stages = (o.stages ?? ['speed', 'gates', 'quality', 'tool-eval', 'load', 'tier2']).filter((s) => ORDER.includes(s))
    const reps = t.replicas.filter((r) => r.idle)
    let at = 0
    const plan: SimRun['plan'] = []
    for (const id of ORDER) {
      if (id !== 'prepare' && id !== 'cleanup' && !stages.includes(id)) continue
      if (id === 'tier2' && demo.broken) continue
      plan.push({ id, start: at, end: at + SECONDS[id] })
      at += SECONDS[id]
    }
    const startedAt = this.now()
    const run: SuiteRun = {
      id: `suite-demo-${++this.n}`, build: { ...input.build, sparks: demo.nodeIds.length }, launcherId: demo.id, modelKey: demo.modelKey!,
      replicas: reps.map((r) => ({ launcherId: r.launcherId, name: r.name, nodeIds: r.nodeIds, hash: null, state: 'waiting', detail: null, startedByRun: true })),
      options: {
        stages, tests: (o.tests ?? TIER2_TESTS.map((x) => x.id)) as LbTestId[], tier2Quick: o.tier2Quick === true, noDraftField: o.noDraftField ?? null, referenceId: o.referenceId ?? null,
      },
      stages: ORDER.map((id) => ({
        id, label: LABEL[id], status: plan.some((p) => p.id === id) || id === 'tier2' ? 'pending' : 'skipped', detail: null, progress: 0, hosts: [], startedAt: null, finishedAt: null,
        estimateMs: SECONDS[id] * 1000, resultIds: [],
      })),
      status: 'running', startedAt, finishedAt: null, error: null, jobId: null,
    }
    this.runs.push({ run, demo, plan, stored: new Set(), cancelledAt: null })
    return this.list().find((r) => r.id === run.id)!
  }

  cancel(id: string): void {
    const r = this.runs.find((x) => x.run.id === id)
    if (!r || this.settle(r).status !== 'running') throw new Error('That run is not running')
    r.cancelledAt = this.now()
  }

  resume(id: string): SuiteRun {
    const r = this.runs.find((x) => x.run.id === id)
    if (!r) throw new Error('Suite run not found')
    const cur = this.settle(r)
    if (cur.status === 'running' || cur.status === 'done') throw new Error(`That run is ${cur.status}`)
    // the simulated resume carries on from where the cancel stopped
    const shift = this.now() - (r.cancelledAt ?? this.now())
    r.run = { ...r.run, startedAt: r.run.startedAt + shift }
    r.cancelledAt = null
    return this.settle(r)
  }

  private store(r: SimRun, kind: BenchResultKind, stage: SuiteStageId, finishedAt: number, result: Record<string, unknown>): string {
    const rep = r.run.replicas[0]
    const id = `res-demo-${r.run.id}-${stage}-${r.stored.size}`
    this.addResult({
      id, build: r.run.build, suiteRunId: r.run.id, kind, startedAt: r.run.startedAt, finishedAt, result,
      settings: {
        launcherId: rep.launcherId, launcherName: rep.name, modelKey: r.run.modelKey, model: 'demo-model', engine: 'vLLM', engineCommit: null, image: null, flags: null,
        hosts: rep.nodeIds, tp: null, streams: 4, workload: `simulated ${stage}`, client: 'SparkMan simulator',
      },
    })
    return id
  }

  /** The run as of now: stages before the clock are done (their results stored once), the one under it is running. */
  private settle(r: SimRun): SuiteRun {
    const now = this.now()
    const stop = r.cancelledAt
    const t = ((stop ?? now) - r.run.startedAt) / 1000
    const d = r.demo
    const stages: SuiteStage[] = r.run.stages.map((s) => {
      const p = r.plan.find((x) => x.id === s.id)
      if (!p) return s.id === 'tier2' && d.broken ? { ...s, status: t >= (r.plan.find((x) => x.id === 'gates')?.end ?? 0) ? 'skipped' : 'pending', detail: t >= (r.plan.find((x) => x.id === 'gates')?.end ?? 0) ? 'not started: a gate failed' : null } : s
      const startedAt = r.run.startedAt + p.start * 1000
      const finishedAt = r.run.startedAt + p.end * 1000
      if (t < p.start) return { ...s, status: stop ? (s.id === 'cleanup' ? 'done' : 'pending') : 'pending', detail: stop && s.id === 'cleanup' ? 'stopped the replicas this run started' : null, finishedAt: stop && s.id === 'cleanup' ? stop : null }
      if (t < p.end) {
        const progress = (t - p.start) / (p.end - p.start)
        if (stop) return { ...s, status: 'failed', detail: 'cancelled', startedAt, finishedAt: stop, progress }
        return { ...s, status: 'running', startedAt, progress, hosts: s.id === 'tier2' ? r.run.replicas.flatMap((x) => x.nodeIds) : d.nodeIds, detail: running(s.id, progress) }
      }
      const out = this.finish(r, s.id, finishedAt)
      return { ...s, ...out, startedAt, finishedAt, progress: 1, hosts: s.id === 'tier2' ? r.run.replicas.flatMap((x) => x.nodeIds) : d.nodeIds }
    })
    const last = r.plan[r.plan.length - 1]
    const ended = stop !== null || t >= last.end
    const failed = stages.filter((s) => s.status === 'failed' && s.detail !== 'cancelled')
    const prepDone = t >= (r.plan[0]?.end ?? 0)
    return {
      ...r.run,
      stages,
      replicas: r.run.replicas.map((x, i) => ({ ...x, state: ended ? 'stopped' : prepDone ? 'ready' : i === 0 ? 'starting' : 'waiting', hash: prepDone ? 'a1b2c3d4e5f6' : null })),
      status: stop ? 'cancelled' : ended ? 'done' : 'running',
      finishedAt: stop ?? (ended ? r.run.startedAt + last.end * 1000 : null),
      error: failed.length ? `failed: ${failed.map((s) => s.label).join(', ')}` : null,
    }
  }

  private finish(r: SimRun, id: SuiteStageId, at: number): Pick<SuiteStage, 'status' | 'detail' | 'resultIds'> {
    const d = r.demo
    const first = !r.stored.has(id)
    r.stored.add(id)
    const ids: string[] = []
    const jitter = (k: string) => 1 + (noise(r.run.id, k) - 0.5) * 0.04
    if (id === 'prepare') return { status: 'done', detail: `${r.run.replicas.length} replica${r.run.replicas.length > 1 ? 's' : ''} serving the same greedy reply`, resultIds: [] }
    if (id === 'cleanup') return { status: 'done', detail: `stopped ${r.run.replicas.map((x) => x.name).join(', ')}`, resultIds: [] }
    if (id === 'speed') {
      if (first) {
        const grid = [...[0, 0.7].flatMap((temperature) => ['prose', 'code', 'count'].map((workload) => ({ temperature, workload }))), { temperature: 1, workload: 'prose' }]
        const decode = grid.flatMap(({ temperature, workload }) => [1, 2, 4].map((streams) => {
          const tokS = d.tokS * [1, 1.7, 2.8][[1, 2, 4].indexOf(streams)] * (temperature === 1 ? 0.62 : temperature ? 0.85 : 1) * jitter(`${temperature}${workload}${streams}`)
          return { temperature, workload, streams, tokS, perStream: tokS / streams, reps: [tokS, tokS, tokS] }
        }))
        ids.push(this.store(r, 'speed', id, at, { decode, prefill: [2048, 8192, 32768].map((size) => ({ size, tokS: d.tokS * 40 * jitter(`p${size}`), ttftS: size / (d.tokS * 40), prompt: size + 20, cached: 0 })) }))
      }
      return { status: 'done', detail: `decode 1 stream ${(d.tokS * jitter('0code1')).toFixed(1)} tok/s (T=0, code), ${(d.tokS * 0.62 * jitter('1prose1')).toFixed(1)} (T=1, prose)`, resultIds: ids }
    }
    if (id === 'gates') {
      const g = (gate: string, status: string, detail: string) => first && ids.push(this.store(r, 'gate', id, at, { gate, status, detail }))
      if (d.broken) {
        g('exact', 'fail', '2 of 5 prompts differ (serial/no-draft/concurrent)')
        g('reuse', 'pass', 'every follow-up resumed at least 0.9 of its prompt from the cache')
        g('needle', 'pass', 'passphrase found at every depth')
        return { status: 'failed', detail: 'a gate failed (exact fail, reuse pass, needle pass); the ZR Eval Suite is not started', resultIds: ids }
      }
      g('exact', r.run.options.noDraftField ? 'pass' : 'unverifiable', r.run.options.noDraftField ? 'all 5 prompts identical serial, without drafts and concurrent' : 'concurrent replies identical; drafting not checked')
      g('reuse', 'pass', 'every follow-up resumed at least 0.9 of its prompt from the cache')
      g('needle', 'pass', 'passphrase found at every depth')
      return { status: 'done', detail: `exact ${r.run.options.noDraftField ? 'pass' : 'unverifiable'}, reuse pass, needle pass`, resultIds: ids }
    }
    if (id === 'quality') {
      if (first) ids.push(this.store(r, 'quality', id, at, { overall: Math.round(d.q * 1000) / 10 + 10, suiteVersion: 2, items: 120 }))
      return { status: 'done', detail: `${Math.round(d.q * 1000) / 10 + 10}% over 8 categories`, resultIds: ids }
    }
    if (id === 'tool-eval') {
      if (first) ids.push(this.store(r, 'tool-eval', id, at, { score: Math.round(d.q * 1100) / 10, scenarios: 69 }))
      return { status: 'done', detail: `score ${Math.round(d.q * 1100) / 10} over 69 scenarios`, resultIds: ids }
    }
    if (id === 'load') return { status: 'skipped', detail: 'AIPerf not installed', resultIds: [] }
    // tier2
    if (first && !r.run.options.tier2Quick) {
      for (const t of r.run.options.tests) {
        const n = { gpqa: 198, mmlu_pro: 700, aime2025: 30, ifeval: 541, livebench_coding: 128, bfcl_live: 200, bfcl_multi_turn: 100, ruler: 80 }[t]
        const mean = Math.min(0.97, d.q + (noise(r.run.id, t) - 0.5) * 0.1)
        const se = Math.sqrt((mean * (1 - mean)) / n)
        const r4 = (v: number) => Math.round(v * 10_000) / 10_000
        const score = { mean: r4(mean), lo: r4(mean - 1.96 * se), hi: r4(mean + 1.96 * se), n, errored: 0, date: new Date(at).toISOString().slice(0, 10), label: `${r.run.build.id}-demo`, suite: '2026.11-2', source: { file: `demo/results/${r.run.build.id}-demo/${t}.jsonl` } }
        ids.push(this.store(r, 'tier2', id, at, { test: t, score, reference: r.run.options.referenceId, pair: r.run.options.referenceId ? { p: 0.42, a_wins: 9, b_wins: 7, matched: n } : null }))
      }
    }
    return { status: 'done', detail: `${r.run.options.tests.length} of ${r.run.options.tests.length} tests${r.run.options.tier2Quick ? ' (quick: wiring check, not on the leaderboard)' : ''}`, resultIds: ids }
  }
}

function running(id: SuiteStageId, p: number): string {
  if (id === 'prepare') return p < 0.5 ? 'copy and sha256 check' : 'starting the launcher'
  if (id === 'speed') return `Decode T=0 · code · ${p < 0.5 ? 1 : 4} stream${p < 0.5 ? '' : 's'}`
  if (id === 'gates') return p < 0.34 ? 'exact' : p < 0.67 ? 'reuse' : 'needle at the window'
  if (id === 'tier2') return `${TIER2_TESTS[Math.min(7, Math.floor(p * 8))].short} running`
  return 'running'
}
