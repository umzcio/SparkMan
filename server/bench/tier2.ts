import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { LbPairTest, LbTestId, LbTestScore } from '../../src/api/types.ts'

/**
 * Tier 2 through the evals repository's own runners (run.py, retry.py, merge.py), the way they are run by hand:
 * one part per test, spread over identical replicas of the build (a replica that finishes takes the next longest
 * test, as sparkq does), errored samples retried once, the parts merged into one label, then each test read back
 * from its per-item results. The evals folder and the account Inspect runs as come from SparkMan's environment.
 */

export interface Tier2Options {
  evalsDir: string
  evalUser: string
  python?: string
  /** seconds per request */
  timeout?: number
  spawn?: (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess
}

export interface Tier2Replica {
  /** a name for logs: the launcher's head */
  name: string
  baseUrl: string
  /** concurrent requests (the streams the server admits) */
  conc: number
  /** the server's API key (a launcher's engine key), handed to the runners as SPARK_API_KEY */
  apiKey?: string
  /** the replica takes work once this settles (a replica still busy with other stages) */
  ready?: Promise<void>
}

/** Hours each test took on a typical 1-Spark build (measured), to order the queue longest first. */
export const TEST_WEIGHT: Record<LbTestId, number> = { mmlu_pro: 7.4, gpqa: 6.0, aime2025: 4.3, ifeval: 4.0, livebench_coding: 2.3, ruler: 1.6, bfcl_multi_turn: 0.6, bfcl_live: 0.2 }
export const TIER2_ORDER = (Object.keys(TEST_WEIGHT) as LbTestId[]).sort((a, b) => TEST_WEIGHT[b] - TEST_WEIGHT[a])

export interface ItemScores {
  /** item id → its score (AIME's four samples averaged), errored items left out */
  items: Record<string, number>
  rows: number
  errored: number
}

/** Per-item scores from a `<test>.jsonl`, as the leaderboard seed's script reads them. */
export function readItems(file: string): ItemScores | null {
  if (!existsSync(file)) return null
  const by = new Map<string, number[]>()
  let rows = 0
  let errored = 0
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    rows++
    const r = JSON.parse(line) as { id: string | number; score: number | null; error?: unknown }
    if (r.error || r.score === null || r.score === undefined) {
      errored++
      continue
    }
    const k = String(r.id)
    by.set(k, [...(by.get(k) ?? []), r.score])
  }
  return { items: Object.fromEntries([...by].map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length])), rows, errored }
}

/** Mean, standard error and n over items. */
export function itemStats(items: Record<string, number>): { mean: number; se: number; n: number } {
  const v = Object.values(items)
  const n = v.length
  const mean = n ? v.reduce((a, b) => a + b, 0) / n : 0
  const sd = n > 1 ? Math.sqrt(v.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 0
  return { mean, se: n ? sd / Math.sqrt(n) : 0, n }
}

function logBinom(n: number, k: number): number {
  let s = 0
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i)
  return s
}

/** Exact two-sided sign test over the items both answered, counting only those where the scores differ. */
export function signTest(a: Record<string, number>, b: Record<string, number>): LbPairTest {
  const ids = Object.keys(a).filter((k) => k in b)
  let wins = 0
  let losses = 0
  for (const k of ids) {
    if (a[k] > b[k]) wins++
    else if (a[k] < b[k]) losses++
  }
  const n = wins + losses
  const k = Math.min(wins, losses)
  let p = 1
  if (n > 0) {
    let tail = 0
    for (let j = 0; j <= k; j++) tail += Math.exp(logBinom(n, j) - n * Math.LN2)
    p = Math.min(1, 2 * tail)
  }
  return { p: Math.round(p * 1e6) / 1e6, a_wins: wins, b_wins: losses, matched: ids.length }
}

export function scoreFrom(items: ItemScores, meta: { label: string; suite: string; file: string; started?: string | null; completed?: string | null; commit?: string | null; parts?: string[] }): LbTestScore {
  const { mean, se, n } = itemStats(items.items)
  const r4 = (v: number) => Math.round(v * 10_000) / 10_000
  return {
    mean: r4(mean), lo: r4(Math.max(0, mean - 1.96 * se)), hi: r4(Math.min(1, mean + 1.96 * se)), n, errored: items.errored,
    date: (meta.completed ?? meta.started ?? '').slice(0, 10) || null, label: meta.label, suite: meta.suite,
    source: { file: meta.file, where: "mean of 'score' over items" }, started: meta.started ?? null, completed: meta.completed ?? null,
    parts: meta.parts, scorer: 'rule-scored (suite README)', judge: 'none: no model grades', commit: meta.commit ?? null, patches: null, image: null,
  }
}

export interface Tier2Progress {
  test: LbTestId
  replica: string
  state: 'running' | 'retrying' | 'done' | 'failed'
  detail?: string
}

export class Tier2Runner {
  private o: Required<Omit<Tier2Options, 'spawn'>> & Pick<Tier2Options, 'spawn'>

  constructor(o: Tier2Options) {
    this.o = { python: 'python3', timeout: 21600, ...o }
  }

  get resultsDir(): string {
    return path.join(this.o.evalsDir, 'results')
  }

  private run(args: string[], signal?: AbortSignal, apiKey?: string): Promise<{ code: number; out: string }> {
    return new Promise((resolve) => {
      const env = { ...process.env, EVAL_USER: this.o.evalUser, ...(apiKey ? { SPARK_API_KEY: apiKey } : {}) }
      const child = (this.o.spawn ?? ((c, a, opts) => nodeSpawn(c, a, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] })))(this.o.python, args, { cwd: this.o.evalsDir, env })
      let out = ''
      child.stdout?.on('data', (d) => (out = (out + String(d)).slice(-20_000)))
      child.stderr?.on('data', (d) => (out = (out + String(d)).slice(-20_000)))
      const kill = () => child.kill('SIGTERM')
      signal?.addEventListener('abort', kill, { once: true })
      // the output ends up in failure reasons: a runner that echoes its environment must not show the key
      const clean = (t: string) => (apiKey ? t.split(apiKey).join('<engine key>') : t)
      child.on('error', (e) => resolve({ code: 127, out: clean(`${out}\n${e.message}`) }))
      child.on('close', (code) => {
        signal?.removeEventListener('abort', kill)
        resolve({ code: code ?? 1, out: clean(out) })
      })
    })
  }

  /**
   * Run `tests` of the build on its replicas and merge them into `label`. Returns the tests that finished; a test
   * whose part failed is left out (and reported through onProgress), a replica that fails takes no more tests.
   */
  async runAll(p: {
    label: string
    model: string
    note: string
    tests: LbTestId[]
    replicas: Tier2Replica[]
    quick?: boolean
    signal?: AbortSignal
    onProgress?: (e: Tier2Progress) => void
  }): Promise<{ done: LbTestId[]; failed: { test: LbTestId; reason: string }[]; merged: string | null }> {
    const queue = [...p.tests].sort((a, b) => TEST_WEIGHT[b] - TEST_WEIGHT[a])
    const done: LbTestId[] = []
    const failed: { test: LbTestId; reason: string }[] = []
    const partOf = (t: LbTestId) => `${p.label}-${t.replace(/_/g, '')}`
    const worker = async (r: Tier2Replica) => {
      await r.ready
      while (queue.length && !p.signal?.aborted) {
        const test = queue.shift()!
        const part = partOf(test)
        p.onProgress?.({ test, replica: r.name, state: 'running' })
        const res = await this.run(['run.py', '--label', part, '--model', p.model, '--base-url', r.baseUrl, '--tier', '2', '--only', test,
          '--conc', String(r.conc), '--timeout', String(this.o.timeout), '--note', `${p.note} Part ${test} on ${r.name}.`, ...(p.quick ? ['--quick'] : [])], p.signal, r.apiKey)
        const dir = p.quick ? `quick-${part}` : part
        let items = readItems(path.join(this.resultsDir, dir, `${test}.jsonl`))
        if (!items) {
          const reason = `run.py exited ${res.code} without results: ${res.out.trim().split('\n').slice(-3).join(' / ')}`
          failed.push({ test, reason })
          p.onProgress?.({ test, replica: r.name, state: 'failed', detail: reason })
          return
        }
        if (items.errored > 0 && !p.quick) {
          p.onProgress?.({ test, replica: r.name, state: 'retrying', detail: `${items.errored} errored samples` })
          await this.run(['retry.py', '--label', dir, '--test', test, '--base-url', r.baseUrl, '--conc', String(r.conc), '--timeout', String(this.o.timeout)], p.signal, r.apiKey)
          items = readItems(path.join(this.resultsDir, dir, `${test}.jsonl`)) ?? items
        }
        done.push(test)
        p.onProgress?.({ test, replica: r.name, state: 'done', detail: `${items.rows} samples, ${items.errored} errored` })
      }
    }
    await Promise.all(p.replicas.map(worker))
    if (p.signal?.aborted || !done.length) return { done, failed, merged: null }
    const parts = done.map((t) => (p.quick ? `quick-${partOf(t)}` : partOf(t)))
    const into = p.quick ? `quick-${p.label}` : p.label
    const m = await this.run(['merge.py', '--into', into, ...parts], p.signal)
    if (m.code !== 0) throw new Error(`merge.py: ${m.out.trim().split('\n').slice(-2).join(' / ')}`)
    return { done, failed, merged: into }
  }

  /** A merged label's test as a leaderboard score, with its per-item scores. */
  readTest(label: string, test: LbTestId): { score: LbTestScore; items: Record<string, number> } | null {
    const dir = path.join(this.resultsDir, label)
    const file = path.join(dir, `${test}.jsonl`)
    const items = readItems(file)
    if (!items) return null
    let man: { suite?: string; tests?: Record<string, { started?: string; completed?: string; part?: string }> } = {}
    try {
      man = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    } catch {
      /* the scores stand without it */
    }
    const t = man.tests?.[test]
    return {
      score: scoreFrom(items, { label, suite: man.suite ?? '', file, started: t?.started?.slice(0, 16) ?? null, completed: t?.completed?.slice(0, 16) ?? null, parts: t?.part ? [t.part] : undefined }),
      items: items.items,
    }
  }
}
