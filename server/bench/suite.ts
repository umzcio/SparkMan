import { createHash, randomUUID } from 'node:crypto'
import type {
  BenchResultBuild, BenchResultKind, BenchResultSettings, Launcher, LbTestId, QualityBenchResult, QualityCategory, StartSuiteInput, SuiteReplica, SuiteRun,
  SuiteRunOptions, SuiteStage, SuiteStageId, SuiteTarget, ToolEvalScenarioResult,
} from '../../src/api/types.ts'
import { qualityVersionLabel } from '../../src/lib/bench.ts'
import { TIER2_TESTS } from '../../src/lib/leaderboard-merge.ts'
import type { FleetDb } from '../fleet/db.ts'
import { streamChat, type BenchTarget } from './client.ts'
import { GATE_CLIENT, exactGate, needleGate, reuseGate, type JsonChatFn } from './gates.ts'
import { LOAD_RULE, runLoadSweep } from './load.ts'
import { toolEvalResult } from './manager.ts'
import type { ResultsStore } from './results.ts'
import { SPEED_CLIENT, SPEED_DEFAULTS, runSpeedSuite, speedWorkload, type ChatFn } from './speed-suite.ts'
import { signTest, type Tier2Runner } from './tier2.ts'

/**
 * "Run full suite": one build, every measurement, results stored with their settings and on the leaderboard.
 *
 * The build is a launcher with a library model. Its replicas are the launchers that serve the same library entry with
 * the same start script and folder (the same recipe on other nodes). The run starts every replica whose nodes are
 * idle (copy and sha256 check first, as any start does), checks they answer the same greedy prompt identically
 * (sparkq's check), runs speed, gates, quality, tool eval and load on the first, and Tier 2 over all of them, the
 * longest test first to whichever replica is free. A failed gate keeps Tier 2 from starting. At the end it stops
 * what it started. Every stage is recorded as it goes, so a restart leaves an interrupted run that can be resumed.
 */

export interface SuiteHost {
  launchers(): Launcher[]
  /** `http://<head>:<port>/v1` */
  baseUrl(l: Launcher): string
  /** the launcher's engine key, sent on every call to its server; null when it uses none */
  engineKey?(l: Launcher): string | null
  /** why a node can't take a run now (held, busy, offline, drained), null when it is idle */
  nodeBusy(id: string, except?: string): string | null
  /** copy and check the launcher's model, then start it (returns once the start is under way) */
  start(launcherId: string): Promise<void>
  stop(launcherId: string): Promise<void>
  /** the start script and env file as text, for the stored settings */
  flags?(l: Launcher): Promise<string | null>
  /** GPU power summed over nodes for a window, W */
  power?(nodeIds: string[], from: number, to: number): number | null
  haystack?(): Promise<string>
  /** per-item Tier 2 scores of a leaderboard build's test, for pairing */
  referenceItems?(buildId: string, test: LbTestId): Record<string, number> | null
  quality?(t: BenchTarget & { contextLength: number }, signal: AbortSignal, onUpdate: (r: QualityBenchResult, progress: number) => void): Promise<QualityBenchResult | null>
  toolEval?(t: BenchTarget & { contextLength: number; nodeIds: string[] }, runId: string, signal: AbortSignal, onProgress: (p: number) => void): Promise<ToolEvalScenarioResult[]>
  tier2?: Tier2Runner | null
  aiperf?: { bin: string | null; user?: string; outDir: string; tokenizer(l: Launcher): string }
  activity(text: string, nodeId: string | null): void
  changed(): void
  /** mirror the run on the Jobs page: a line of output per event */
  job?: { begin(name: string): string; line(id: string, text: string): void; end(id: string, ok: boolean): void }
}

export const STAGES: { id: SuiteStageId; label: string }[] = [
  { id: 'prepare', label: 'Copy, check and start' },
  { id: 'speed', label: 'Speed suite' },
  { id: 'gates', label: 'Gates: exact, reuse, needle' },
  { id: 'quality', label: 'Quick quality' },
  { id: 'tool-eval', label: 'Tool eval' },
  { id: 'load', label: 'Load (AIPerf)' },
  { id: 'tier2', label: 'ZR Eval Suite' },
  { id: 'cleanup', label: 'Stop and free the nodes' },
]
const OPTIONAL: SuiteStageId[] = ['speed', 'gates', 'quality', 'tool-eval', 'load', 'tier2']

/** Minutes each stage took last time we measured it by hand (INVENTORY), by Spark count, for runs with no history. */
const DEFAULT_MIN: Record<SuiteStageId, (sparks: number, replicas: number) => number> = {
  prepare: (s) => (s >= 4 ? 12 : s >= 2 ? 6 : 2),
  // measured before prose at T=1 joined (11 and 20 min for 66 rounds), scaled to its 75
  speed: (s) => (s >= 4 ? 23 : 13),
  gates: () => 15,
  quality: () => 25,
  'tool-eval': () => 21,
  load: () => 40,
  tier2: (s, r) => (s >= 4 ? 32 * 60 : 26 * 60) / Math.max(1, r),
  cleanup: () => 2,
}

const LOAD_TIMEOUT_MS = 70 * 60_000
const GREEDY_PROMPT = 'Explain in three sentences why the sky is blue.'

const isTest = (t: string): t is LbTestId => TIER2_TESTS.some((x) => x.id === t)

/** Launchers that serve the same library model with the same recipe as `l`, `l` first. */
export function replicasOf(l: Launcher, all: Launcher[]): Launcher[] {
  if (!l.model) return [l]
  const base = (d: string) => d.replace(/\/+$/, '').split('/').pop()
  const same = all.filter(
    (x) => x.id !== l.id && !x.archived && x.model?.key === l.model!.key && x.startScript === l.startScript && base(x.dir) === base(l.dir) && x.nodeIds.length === l.nodeIds.length && !x.nodeIds.some((n) => l.nodeIds.includes(n)),
  )
  return [l, ...same]
}

export class SuiteManager {
  private db: FleetDb
  private host: SuiteHost
  private results: ResultsStore
  private now: () => number
  private sleep: (ms: number) => Promise<void>
  private aborts = new Map<string, AbortController>()

  constructor(host: SuiteHost, db: FleetDb, results: ResultsStore, opts: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}) {
    this.host = host
    this.db = db
    this.results = results
    this.now = opts.now ?? Date.now
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    db.db.exec('CREATE TABLE IF NOT EXISTS suite_runs (id TEXT PRIMARY KEY, started INTEGER NOT NULL, data TEXT NOT NULL)')
    for (const r of this.list().filter((x) => x.status === 'running')) {
      this.save({ ...r, status: 'interrupted', finishedAt: this.now(), error: 'SparkMan restarted during the run; resume it to carry on (finished stages are kept)', stages: r.stages.map((s) => (s.status === 'running' ? { ...s, status: 'pending', detail: 'interrupted' } : s)) })
    }
  }

  list(): SuiteRun[] {
    return (this.db.db.prepare('SELECT data FROM suite_runs ORDER BY started DESC').all() as { data: string }[]).map((r) => JSON.parse(r.data) as SuiteRun)
  }

  get(id: string): SuiteRun | null {
    const row = this.db.db.prepare('SELECT data FROM suite_runs WHERE id = ?').get(id) as { data: string } | undefined
    return row ? (JSON.parse(row.data) as SuiteRun) : null
  }

  private save(r: SuiteRun): void {
    this.db.db.prepare('INSERT OR REPLACE INTO suite_runs (id, started, data) VALUES (?, ?, ?)').run(r.id, r.startedAt, JSON.stringify(r))
    this.host.changed()
  }

  private patch(id: string, fn: (r: SuiteRun) => SuiteRun): SuiteRun {
    const cur = this.get(id)
    if (!cur) throw new Error('Suite run not found')
    const next = fn(cur)
    this.save(next)
    return next
  }

  private stage(id: string, sid: SuiteStageId, p: Partial<SuiteStage>): void {
    this.patch(id, (r) => ({ ...r, stages: r.stages.map((s) => (s.id === sid ? { ...s, ...p } : s)) }))
  }

  /** Launchers with a library model, their replicas and why each can't run now. */
  targets(): SuiteTarget[] {
    const all = this.host.launchers().filter((l) => !l.archived)
    const running = this.list().filter((r) => r.status === 'running')
    return all.map((l) => {
      const reps = replicasOf(l, all)
      const busyRun = running.find((r) => r.replicas.some((x) => x.launcherId === l.id))
      const busyNode = l.nodeIds.map((n) => this.host.nodeBusy(n, l.id)).find(Boolean) ?? null
      const problem = !l.model
        ? 'No library model: set one in the launcher so the suite can copy and check it'
        : busyRun
          ? `A full suite is running on it (${busyRun.build.name})`
          : l.state !== 'idle' && l.state !== 'failed'
            ? `It is ${l.state}; the suite starts and stops it itself`
            : busyNode
      return {
        launcherId: l.id, name: l.name, nodeIds: l.nodeIds, modelKey: l.model?.key ?? null, state: l.state, problem,
        replicas: reps.map((x) => ({ launcherId: x.id, name: x.name, nodeIds: x.nodeIds, state: x.state, idle: (x.state === 'idle' || x.state === 'failed') && !x.nodeIds.some((n) => this.host.nodeBusy(n, x.id)) })),
      }
    })
  }

  /** How long a stage should take: the median of past runs' same stage on builds with as many Sparks, else a measured default. */
  estimate(sid: SuiteStageId, sparks: number, replicas: number): number {
    const past = this.list()
      .filter((r) => r.build.sparks === sparks)
      .flatMap((r) => r.stages.filter((s) => s.id === sid && s.status === 'done' && s.startedAt && s.finishedAt).map((s) => s.finishedAt! - s.startedAt!))
      .sort((a, b) => a - b)
    if (past.length) return past[Math.floor(past.length / 2)]
    return DEFAULT_MIN[sid](sparks, replicas) * 60_000
  }

  start(input: StartSuiteInput): SuiteRun {
    const t = this.targets().find((x) => x.launcherId === input.launcherId)
    if (!t) throw new Error('Launcher not found')
    if (t.problem) throw new Error(t.problem)
    const b = input.build
    if (!b || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(String(b.id ?? ''))) throw new Error('Build id must be lowercase letters, digits, dot, dash or underscore')
    if (!String(b.name ?? '').trim()) throw new Error('Build name is required')
    const o = input.options ?? {}
    const options: SuiteRunOptions = {
      stages: (o.stages ?? OPTIONAL).filter((s) => OPTIONAL.includes(s)),
      tests: (o.tests ?? TIER2_TESTS.map((x) => x.id)).filter(isTest),
      tier2Quick: o.tier2Quick === true,
      noDraftField: typeof o.noDraftField === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(o.noDraftField) ? o.noDraftField : null,
      referenceId: typeof o.referenceId === 'string' && o.referenceId ? o.referenceId : null,
    }
    const reps = t.replicas.filter((r, i) => i === 0 || r.idle)
    const sparks = t.nodeIds.length
    const build: BenchResultBuild = { ...b, sparks }
    const run: SuiteRun = {
      id: `suite-${this.now().toString(36)}-${randomUUID().slice(0, 4)}`,
      build, launcherId: t.launcherId, modelKey: t.modelKey!,
      replicas: reps.map((r) => ({ launcherId: r.launcherId, name: r.name, nodeIds: r.nodeIds, hash: null, state: 'waiting', detail: null, startedByRun: false })),
      options,
      stages: STAGES.map((s) => ({
        id: s.id, label: s.label, status: s.id === 'prepare' || s.id === 'cleanup' || options.stages.includes(s.id) ? 'pending' : 'skipped',
        detail: null, progress: 0, hosts: [], startedAt: null, finishedAt: null, estimateMs: this.estimate(s.id, sparks, reps.length), resultIds: [],
      })),
      status: 'running', startedAt: this.now(), finishedAt: null, error: null, jobId: null,
    }
    this.save(run)
    this.launch(run.id)
    return this.get(run.id)!
  }

  /** Carry on an interrupted or failed run: stages that finished are kept. */
  resume(id: string): SuiteRun {
    const r = this.get(id)
    if (!r) throw new Error('Suite run not found')
    if (r.status === 'running') throw new Error('That run is still running')
    if (r.status === 'done') throw new Error('That run finished')
    this.save({
      ...r, status: 'running', finishedAt: null, error: null,
      stages: r.stages.map((s) => (s.status === 'failed' || (s.status === 'running') ? { ...s, status: 'pending', detail: null } : s.id === 'cleanup' ? { ...s, status: 'pending' } : s)),
      replicas: r.replicas.map((x) => ({ ...x, state: x.state === 'dropped' ? 'dropped' : 'waiting' })),
    })
    this.launch(id)
    return this.get(id)!
  }

  cancel(id: string): void {
    const r = this.get(id)
    if (!r || r.status !== 'running') throw new Error('That run is not running')
    this.aborts.get(id)?.abort()
  }

  private launch(id: string): void {
    const ctl = new AbortController()
    this.aborts.set(id, ctl)
    void this.execute(id, ctl.signal).finally(() => this.aborts.delete(id))
  }

  private log(id: string, text: string): void {
    const r = this.get(id)
    if (r?.jobId) this.host.job?.line(r.jobId, `${new Date(this.now()).toISOString().slice(11, 19)} ${text}`)
  }

  private launcher(id: string): Launcher {
    const l = this.host.launchers().find((x) => x.id === id)
    if (!l) throw new Error(`Launcher ${id} is gone`)
    return l
  }

  private async waitServing(launcherId: string, signal: AbortSignal): Promise<Launcher> {
    const t0 = this.now()
    for (;;) {
      if (signal.aborted) throw new Error('cancelled')
      const l = this.launcher(launcherId)
      if (l.state === 'serving') return l
      if (l.state === 'failed' || (l.state === 'idle' && this.now() - t0 > 30_000)) throw new Error(l.detail ?? `${l.name} did not start`)
      if (this.now() - t0 > LOAD_TIMEOUT_MS) throw new Error(`${l.name} did not reach serving within ${LOAD_TIMEOUT_MS / 60_000} min`)
      await this.sleep(5000)
    }
  }

  private target(l: Launcher): BenchTarget & { contextLength: number; nodeIds: string[] } {
    const key = this.host.engineKey?.(l) ?? null
    return { baseUrl: this.host.baseUrl(l), model: l.models[0] ?? '', contextLength: l.contextLength || l.contextWindow || 0, nodeIds: l.nodeIds, ...(key ? { apiKey: key } : {}) }
  }

  private chat(l: Launcher, signal: AbortSignal): ChatFn {
    const t = this.target(l)
    return (body) => streamChat(t, body, signal, this.now)
  }

  private jsonChat(l: Launcher, signal: AbortSignal): JsonChatFn {
    const t = this.target(l)
    return async (body) => {
      const headers = { 'content-type': 'application/json', ...(t.apiKey ? { authorization: `Bearer ${t.apiKey}` } : {}) }
      const r = await fetch(`${t.baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify({ ...body, model: t.model }), signal })
      if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`)
      const j = (await r.json()) as { choices: { message: { role: string; content: string | null } }[]; usage: Awaited<ReturnType<JsonChatFn>>['usage'] }
      return { message: j.choices[0].message, usage: j.usage }
    }
  }

  private async greedyHash(l: Launcher, signal: AbortSignal): Promise<string> {
    const r = await this.chat(l, signal)({ messages: [{ role: 'user', content: GREEDY_PROMPT }], temperature: 0, max_tokens: 256, chat_template_kwargs: { enable_thinking: false } })
    if (!r.ok) throw new Error(`greedy check: ${r.error}`)
    return createHash('sha256').update(r.text).digest('hex').slice(0, 12)
  }

  private async settings(run: SuiteRun, l: Launcher, workload: string, client: string): Promise<BenchResultSettings> {
    return {
      launcherId: l.id, launcherName: l.name, modelKey: l.model?.key ?? run.modelKey, model: l.models[0] ?? '', engine: l.engine, engineCommit: null, image: null,
      flags: (await this.host.flags?.(l).catch(() => null)) ?? null, hosts: l.nodeIds, tp: null, streams: null, workload, client,
    }
  }

  private async store(run: SuiteRun, sid: SuiteStageId, kind: BenchResultKind, l: Launcher, startedAt: number, workload: string, client: string, result: Record<string, unknown>): Promise<void> {
    const rec = this.results.add({ build: run.build, suiteRunId: run.id, kind, startedAt, finishedAt: this.now(), settings: await this.settings(run, l, workload, client), result })
    this.patch(run.id, (r) => ({ ...r, stages: r.stages.map((s) => (s.id === sid ? { ...s, resultIds: [...s.resultIds, rec.id] } : s)) }))
  }

  private async execute(id: string, signal: AbortSignal): Promise<void> {
    let run = this.get(id)!
    if (this.host.job && !run.jobId) {
      const jobId = this.host.job.begin(`Full suite: ${run.build.name}`)
      run = this.patch(id, (r) => ({ ...r, jobId }))
    }
    const todo = (sid: SuiteStageId) => this.get(id)!.stages.find((s) => s.id === sid)!.status === 'pending'
    const runStage = async (sid: SuiteStageId, hosts: string[], fn: () => Promise<string>) => {
      if (!todo(sid)) return
      if (signal.aborted) throw new Error('cancelled')
      this.stage(id, sid, { status: 'running', startedAt: this.now(), hosts, detail: null, progress: 0 })
      this.log(id, `${sid}: started on ${hosts.join(' + ')}`)
      try {
        const detail = await fn()
        this.stage(id, sid, { status: 'done', finishedAt: this.now(), detail, progress: 1 })
        this.log(id, `${sid}: ${detail}`)
      } catch (e) {
        if (e instanceof SkipStage && !signal.aborted) {
          this.stage(id, sid, { status: 'skipped', finishedAt: this.now(), detail: e.message })
          this.log(id, `${sid}: skipped, ${e.message}`)
          return
        }
        const msg = signal.aborted ? 'cancelled' : e instanceof Error ? e.message : String(e)
        this.stage(id, sid, { status: 'failed', finishedAt: this.now(), detail: msg })
        this.log(id, `${sid}: FAILED ${msg}`)
        throw e
      }
    }
    let failure: string | null = null
    try {
      // 1. copy, check and start every replica whose nodes are idle; the first must come up
      await runStage('prepare', run.replicas.flatMap((r) => r.nodeIds), async () => {
        const reps = this.get(id)!.replicas
        let ready = 0
        for (const [i, rep] of reps.entries()) {
          if (rep.state === 'dropped') continue
          const setRep = (p: Partial<SuiteReplica>) => this.patch(id, (r) => ({ ...r, replicas: r.replicas.map((x) => (x.launcherId === rep.launcherId ? { ...x, ...p } : x)) }))
          try {
            let l = this.launcher(rep.launcherId)
            if (l.state !== 'serving') {
              if (i > 0) {
                const busy = l.nodeIds.map((n) => this.host.nodeBusy(n, l.id)).find(Boolean)
                if (busy) {
                  setRep({ state: 'dropped', detail: busy })
                  continue
                }
              }
              setRep({ state: 'starting', detail: 'copy and check, then start' })
              this.stage(id, 'prepare', { detail: `starting ${l.name}` })
              await this.host.start(l.id)
              setRep({ startedByRun: true })
              l = await this.waitServing(l.id, signal)
            }
            const hash = await this.greedyHash(l, signal)
            const first = this.get(id)!.replicas.find((x) => x.hash)?.hash ?? null
            if (first && hash !== first) {
              setRep({ state: 'dropped', hash, detail: `greedy reply ${hash} differs from the first replica's ${first}` })
              continue
            }
            setRep({ state: 'ready', hash, detail: null })
            ready++
            this.stage(id, 'prepare', { progress: (i + 1) / reps.length })
          } catch (e) {
            if (i === 0 || signal.aborted) throw e
            setRep({ state: 'dropped', detail: e instanceof Error ? e.message : String(e) })
          }
        }
        return `${ready} replica${ready === 1 ? '' : 's'} serving the same greedy reply`
      })

      const primary = () => this.launcher(this.get(id)!.replicas[0].launcherId)
      const p0 = primary()

      await runStage('speed', p0.nodeIds, async () => {
        const t0 = this.now()
        const opts = { ...SPEED_DEFAULTS, contextLength: this.target(p0).contextLength }
        const r = await runSpeedSuite(this.chat(p0, signal), opts, signal, (p) => this.stage(id, 'speed', { progress: p.done / p.total, detail: p.stage }))
        await this.store(this.get(id)!, 'speed', 'speed', p0, t0, speedWorkload(opts), SPEED_CLIENT, r as unknown as Record<string, unknown>)
        const one = (temperature: number, workload: string) => r.decode.find((d) => d.temperature === temperature && d.workload === workload && d.streams === 1)?.tokS.toFixed(1) ?? '?'
        return `decode 1 stream ${one(0, 'code')} tok/s (T=0, code), ${one(1, 'prose')} (T=1, prose)`
      })

      let gatesFailed = false
      await runStage('gates', p0.nodeIds, async () => {
        const window = this.target(p0).contextLength
        const out: string[] = []
        const t0 = this.now()
        const exact = await exactGate(this.chat(p0, signal), { noDraftField: this.get(id)!.options.noDraftField })
        await this.store(this.get(id)!, 'gates', 'gate', p0, t0, `exact: ${EXACT_DESC}${this.get(id)!.options.noDraftField ? `, no-draft field ${this.get(id)!.options.noDraftField}` : ''}`, GATE_CLIENT, exact as unknown as Record<string, unknown>)
        out.push(`exact ${exact.status}`)
        this.stage(id, 'gates', { progress: 1 / 3, detail: out.join(', ') })
        const t1 = this.now()
        const reuse = await reuseGate(this.jsonChat(p0, signal))
        await this.store(this.get(id)!, 'gates', 'gate', p0, t1, 'reuse: ~30K-token conversation, 4 follow-ups, >= 0.9 from the cache', GATE_CLIENT, reuse as unknown as Record<string, unknown>)
        out.push(`reuse ${reuse.status}`)
        this.stage(id, 'gates', { progress: 2 / 3, detail: out.join(', ') })
        const t2 = this.now()
        let needle
        if (!window) needle = { gate: 'needle' as const, status: 'error' as const, detail: 'could not run: the server reports no context window' }
        else if (!this.host.haystack) needle = { gate: 'needle' as const, status: 'error' as const, detail: 'could not run: no haystack on this SparkMan' }
        else {
          const hay = await this.host.haystack().catch((e: unknown) => e as Error)
          needle = hay instanceof Error ? { gate: 'needle' as const, status: 'error' as const, detail: `could not run: ${hay.message}` } : await needleGate(this.chat(p0, signal), hay, { size: Math.max(4096, window - 2304) })
        }
        await this.store(this.get(id)!, 'gates', 'gate', p0, t2, `needle: WikiText-2 prose at ~${window - 2304} prompt tokens, depths 0.5/0.1/0.9, reasoning off`, GATE_CLIENT, needle as unknown as Record<string, unknown>)
        out.push(`needle ${needle.status}`)
        gatesFailed = [exact, reuse, needle].some((g) => g.status === 'fail')
        if (gatesFailed) throw new Error(`a gate failed (${out.join(', ')}); the ZR Eval Suite is not started`)
        return out.join(', ')
      }).catch((e) => {
        if (signal.aborted) throw e
        gatesFailed = true
      })
      if (gatesFailed && todo('tier2')) this.stage(id, 'tier2', { status: 'skipped', detail: 'not started: a gate failed or could not finish' })

      // Tier 2 starts on the other replicas now; the first joins once its own stages are done
      let primaryFree!: () => void
      const primaryReady = new Promise<void>((r) => (primaryFree = r))
      const tier2 = todo('tier2') ? this.tier2(id, signal, primaryReady) : Promise.resolve()
      try {
        await runStage('quality', p0.nodeIds, async () => {
          if (!this.host.quality) throw new Error('the quality suite is not available on this SparkMan')
          const t0 = this.now()
          const cats: QualityCategory[] = ['qa', 'reasoning', 'arithmetic', 'state', 'gsm8k', 'mmlu', 'instruction', 'long-recall']
          const r = await this.host.quality(this.target(p0), signal, (_x, progress) => this.stage(id, 'quality', { progress }))
          if (!r) throw new Error('cancelled')
          const items = r.categories.reduce((a, c) => a + c.items, 0)
          await this.store(this.get(id)!, 'quality', 'quality', p0, t0, `sparkDash quality ${qualityVersionLabel(r)}: ${cats.join(', ')}; greedy, 4 at a time`, 'SparkMan quality bench (sparkDash vendored)', { overall: r.overall, suiteVersion: r.suiteVersion, scoringVersion: r.scoringVersion, items, categories: r.categories.map(({ passed: _p, ...c }) => c) })
          return `${r.overall ?? '?'}% over ${r.categories.length} categories`
        }).catch(() => undefined)
        await runStage('tool-eval', p0.nodeIds, async () => {
          if (!this.host.toolEval) throw new Error('tool-eval-bench is not installed on the SparkMan host')
          const t0 = this.now()
          const rows = await this.host.toolEval(this.target(p0), id, signal, (progress) => this.stage(id, 'tool-eval', { progress }))
          const r = toolEvalResult(rows)
          if (r.kind !== 'tool-eval') throw new Error('unexpected result')
          await this.store(this.get(id)!, 'tool-eval', 'tool-eval', p0, t0, 'tool-eval-bench full suite (every scenario), no warm-up', 'tool-eval-bench', { score: r.score, scenarios: rows.length, categories: r.categories })
          return `score ${r.score ?? '?'} over ${rows.length} scenarios`
        }).catch(() => undefined)
        await runStage('load', p0.nodeIds, async () => {
          const a = this.host.aiperf
          // not passed to AIPerf yet: as a command-line flag the key would show to every account on this host
          if (this.host.engineKey?.(p0)) throw new SkipStage('not run on an engine with an API key yet (the key would be on AIPerf\'s command line)')
          const t0 = this.now()
          const r = await runLoadSweep({
            bin: a?.bin ?? null, user: a?.user, model: p0.models[0] ?? '', url: this.host.baseUrl(p0).replace(/\/v1$/, ''), tokenizer: a?.tokenizer(p0) ?? '',
            outDir: `${a?.outDir ?? '/tmp'}/${id}`, now: this.now, signal, power: (from, to) => this.host.power?.(p0.nodeIds, from, to) ?? null,
            onProgress: (i, n) => this.stage(id, 'load', { progress: i / n }),
          })
          if (r.status === 'skipped') throw new SkipStage(r.detail)
          if (r.status === 'failed') throw new Error(r.detail)
          await this.store(this.get(id)!, 'load', 'load', p0, t0, `AIPerf, synthetic chat ${LOAD_RULE.isl} in / ${LOAD_RULE.osl} out, levels ${r.levels.map((x) => x.concurrency).join('/')}`, 'AIPerf', r as unknown as Record<string, unknown>)
          return r.detail
        }).catch(() => undefined)
      } finally {
        primaryFree()
      }
      await tier2
    } catch (e) {
      failure = signal.aborted ? 'cancelled' : e instanceof Error ? e.message : String(e)
    }

    // stop what this run started, whatever happened
    this.stage(id, 'cleanup', { status: 'running', startedAt: this.now() })
    const stopped: string[] = []
    for (const rep of this.get(id)!.replicas.filter((r) => r.startedByRun && r.state !== 'stopped')) {
      try {
        await this.host.stop(rep.launcherId)
        stopped.push(rep.name)
        this.patch(id, (r) => ({ ...r, replicas: r.replicas.map((x) => (x.launcherId === rep.launcherId ? { ...x, state: 'stopped' } : x)) }))
      } catch (e) {
        this.log(id, `cleanup: could not stop ${rep.name}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    this.stage(id, 'cleanup', { status: 'done', finishedAt: this.now(), progress: 1, detail: stopped.length ? `stopped ${stopped.join(', ')}` : 'nothing to stop' })
    const end = this.get(id)!
    const anyFailed = end.stages.some((s) => s.status === 'failed')
    const status = signal.aborted ? 'cancelled' : failure ? 'failed' : 'done'
    this.save({ ...end, status, finishedAt: this.now(), error: failure ?? (anyFailed ? `failed: ${end.stages.filter((s) => s.status === 'failed').map((s) => s.label).join(', ')}` : null) })
    this.host.activity(`Full suite on ${end.build.name}: ${status}${failure ? ` (${failure})` : ''}`, end.replicas[0]?.nodeIds[0] ?? null)
    if (end.jobId) this.host.job?.end(end.jobId, status === 'done' && !anyFailed)
  }

  private async tier2(id: string, signal: AbortSignal, primaryReady: Promise<void>): Promise<void> {
    const run = this.get(id)!
    const ready = run.replicas.filter((r) => r.state === 'ready')
    const hosts = ready.flatMap((r) => r.nodeIds)
    this.stage(id, 'tier2', { status: 'running', startedAt: this.now(), hosts })
    try {
      const t2 = this.host.tier2
      if (!t2) throw new Error('The ZR Eval Suite is not set up on this SparkMan (evals folder and account)')
      const label = `${run.build.id}-${run.id.split('-').slice(1).join('')}`
      const total = run.options.tests.length
      let finished = 0
      const tasks = ready.map((r, i) => {
        const l = this.launcher(r.launcherId)
        const key = this.host.engineKey?.(l) ?? null
        return { name: r.nodeIds[0], baseUrl: this.host.baseUrl(l), conc: 4, ready: i === 0 ? primaryReady : Promise.resolve(), ...(key ? { apiKey: key } : {}) }
      })
      const out = await t2.runAll({
        label, model: this.launcher(ready[0].launcherId).models[0] ?? '', tests: run.options.tests, quick: run.options.tier2Quick, signal,
        note: `SparkMan full suite ${run.id}. Build ${run.build.id} (${run.modelKey}), ${run.build.sparks} Spark${run.build.sparks > 1 ? 's' : ''}, ${ready.length} replica${ready.length > 1 ? 's' : ''}.`,
        replicas: tasks,
        onProgress: (e) => {
          if (e.state === 'done' || e.state === 'failed') finished++
          this.stage(id, 'tier2', { progress: finished / total, detail: `${e.test} ${e.state} on ${e.replica}${e.detail ? ` (${e.detail})` : ''}` })
          this.log(id, `tier2: ${e.test} ${e.state} on ${e.replica}${e.detail ? ` (${e.detail})` : ''}`)
        },
      })
      if (!out.merged) throw new Error(out.failed.map((f) => `${f.test}: ${f.reason}`).join('; ') || 'no test finished')
      if (!run.options.tier2Quick) {
        const lead = this.launcher(ready[0].launcherId)
        for (const test of out.done) {
          const t = t2.readTest(out.merged, test)
          if (!t) continue
          const ref = run.options.referenceId ? this.host.referenceItems?.(run.options.referenceId, test) ?? null : null
          const pair = ref ? signTest(t.items, ref) : null
          await this.store(this.get(id)!, 'tier2', 'tier2', lead, this.get(id)!.stages.find((s) => s.id === 'tier2')!.startedAt ?? this.now(),
            `ZR Eval Suite ${test}, suite ${t.score.suite}, T 0.6, top-p 0.95, 32K out, 4 concurrent; label ${out.merged}`, 'evals run.py (Inspect)',
            { test, score: t.score, items: t.items, reference: run.options.referenceId, pair })
        }
      }
      const detail = `${out.done.length} of ${total} tests${out.failed.length ? `; failed: ${out.failed.map((f) => f.test).join(', ')}` : ''}${run.options.tier2Quick ? ' (quick: wiring check, not on the leaderboard)' : ''}`
      this.stage(id, 'tier2', { status: out.failed.length ? 'failed' : 'done', finishedAt: this.now(), progress: 1, detail })
    } catch (e) {
      this.stage(id, 'tier2', { status: 'failed', finishedAt: this.now(), detail: signal.aborted ? 'cancelled' : e instanceof Error ? e.message : String(e) })
    }
  }
}

class SkipStage extends Error {}

/** Launcher flags as stored with a result: values of anything named like a key, token, secret or password, and
 * strings shaped like API keys, are replaced, so a stored result never carries a credential. */
export function redactSecrets(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/^(\s*(?:export\s+)?(?:[A-Za-z_][A-Za-z0-9_]*)?(?:KEY|TOKEN|SECRET|PASS(?:WORD)?|AUTH)[A-Za-z0-9_]*\s*=\s*).+$/i, '$1<redacted>'))
    .join('\n')
    .replace(/\b(hf_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g, '<redacted>')
    .replace(/(--(?:api-key|token|hf-token)[= ])(\S+)/gi, '$1<redacted>')
}

const EXACT_DESC = '5 fixed prompts, 160 tokens, greedy: serial vs no-draft vs all at once'

