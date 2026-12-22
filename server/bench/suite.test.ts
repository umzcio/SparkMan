// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Launcher, LbTestId, SuiteRun } from '../../src/api/types.ts'
import { mergeResults } from '../../src/lib/leaderboard-merge.ts'
import { FleetDb } from '../fleet/db.ts'
import { ResultsStore } from './results.ts'
import { SuiteManager, redactSecrets, replicasOf, type SuiteHost } from './suite.ts'
import type { Tier2Runner } from './tier2.ts'

afterEach(() => vi.unstubAllGlobals())

function launcher(id: string, nodeIds: string[], over: Partial<Launcher> = {}): Launcher {
  return {
    id, name: `L ${id}`, nodeIds, dir: '~/serve/model-a', startScript: 'start.sh', stopScript: null, port: 8000, sudo: false, caps: [], maxOutput: null, notes: '',
    model: { key: 'Org__model-a', dir: '~/models/model-a' }, state: 'idle', detail: null, startedAt: null, models: [], engine: 'TensorFold', contextLength: 0,
    lastStartedAt: null, archived: false, deploy: null, engineKeySet: false, ...over,
  }
}

const haystack = Array.from({ length: 3000 }, (_, i) => `Paragraph ${i} ${'lorem ipsum dolor sit amet '.repeat(8)}`).join('\n\n')

/**
 * A fake OpenAI server per launcher (by host in the URL). `broken` answers differently when requests overlap (the
 * negative control: such a build must fail the exact gate); `odd` gives another greedy reply (a different build).
 */
function fakeServers(opts: { broken?: string[]; odd?: string[] } = {}) {
  let inFlight = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const host = new URL(url).hostname
    const b = JSON.parse(String(init.body)) as Record<string, unknown> & { messages: { role: string; content: string }[]; stream?: boolean }
    const content = b.messages.at(-1)!.content
    if (!b.stream) {
      // reuse gate: non-streamed turns; resume 95% from the cache after the first
      const pt = Math.round(b.messages.map((m) => m.content ?? '').join('').length / 4)
      const turn = b.messages.filter((m) => m.role === 'assistant').length
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'word' } }], usage: { prompt_tokens: pt, prompt_tokens_details: { cached_tokens: turn ? Math.floor(pt * 0.95) : 0 } } }))
    }
    inFlight++
    await new Promise((r) => setTimeout(r, 1))
    const crowded = inFlight > 1
    inFlight--
    const code = /passphrase for the archive is ([0-9a-f]{10})\./.exec(content)?.[1]
    let text = code ?? `reply to ${content.slice(0, 40)}`
    if (opts.broken?.includes(host) && crowded && !code) text = 'something else'
    if (opts.odd?.includes(host) && content.startsWith('Explain in three sentences')) text = 'a different build'
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: ' end' } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}`,
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: Math.round(content.length / 4) + 20, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 0 } } })}`,
      'data: [DONE]', '',
    ].join('\n\n')
    return new Response(sse, { headers: { 'content-type': 'text/event-stream' } })
  }))
}

function setup(ls: Launcher[], opts: { busy?: Record<string, string>; tier2?: boolean; db?: FleetDb } = {}) {
  const db = opts.db ?? new FleetDb(':memory:')
  const results = new ResultsStore(db)
  const launchers = ls
  const runAll = vi.fn(async (p: Parameters<Tier2Runner['runAll']>[0]) => {
    const seen: string[] = []
    for (const r of p.replicas) await r.ready
    for (const [i, t] of p.tests.entries()) {
      const r = p.replicas[i % p.replicas.length]
      seen.push(r.name)
      p.onProgress?.({ test: t, replica: r.name, state: 'done' })
    }
    return { done: p.tests, failed: [], merged: p.label }
  })
  const tier2 = {
    runAll,
    readTest: (_label: string, test: LbTestId) => ({ score: { mean: 0.8, lo: 0.75, hi: 0.85, n: 100, errored: 0, date: '2026-12-01', label: 'x', suite: '2026.11-2', source: { file: 'results/x.jsonl' } }, items: { [`${test}-1`]: 1, [`${test}-2`]: 0 } }),
  } as unknown as Tier2Runner
  const stop = vi.fn(async (id: string) => {
    const l = launchers.find((x) => x.id === id)!
    l.state = 'idle'
    l.models = []
  })
  const host: SuiteHost = {
    launchers: () => launchers,
    baseUrl: (l) => `http://${l.nodeIds[0]}:${l.port}/v1`,
    nodeBusy: (n) => opts.busy?.[n] ?? null,
    start: async (id) => {
      const l = launchers.find((x) => x.id === id)!
      Object.assign(l, { state: 'serving', models: ['model-a'], contextLength: 32768 })
    },
    stop,
    haystack: async () => haystack,
    referenceItems: () => ({ 'gpqa-1': 0, 'gpqa-2': 0 }),
    quality: async (_t, _s, onUpdate) => {
      const r = { kind: 'quality' as const, categories: [{ category: 'qa' as const, items: 10, correct: 9, percent: 90, meanCompletionTokens: 10, hitMaxTokens: 0, passed: [] }], overall: 90, suiteVersion: 2 }
      onUpdate(r, 1)
      return r
    },
    toolEval: async () => [{ id: 'TC-01', category: 'A', status: 'pass', points: 2 }],
    tier2: opts.tier2 === false ? null : tier2,
    aiperf: { bin: null, outDir: '/tmp', tokenizer: () => '' },
    activity: vi.fn(),
    changed: vi.fn(),
  }
  const m = new SuiteManager(host, db, results, { sleep: () => new Promise((r) => setImmediate(r)) })
  return { m, results, runAll, stop, host, db }
}

async function finish(m: SuiteManager, id: string): Promise<SuiteRun> {
  for (let i = 0; i < 4000; i++) {
    const r = m.get(id)!
    if (r.status !== 'running') return r
    await new Promise((res) => setTimeout(res, 2))
  }
  throw new Error('suite did not finish')
}

const build = { id: 'model-a-1x', name: 'Model A 1×', baseModel: 'Model A', origin: 'ours' as const, quant: 'NVFP4', engine: 'TensorFold', sparks: 1 }

describe('full suite', () => {
  it('runs every stage, spreads Tier 2 over the ready replicas, stores results with settings and stops what it started', async () => {
    fakeServers()
    const ls = [launcher('a', ['n1']), launcher('b', ['n2']), launcher('c', ['n3']), launcher('x', ['n4'], { model: { key: 'Other__model', dir: '~/m' } })]
    const { m, results, runAll, stop } = setup(ls, { busy: { n3: 'held by another launcher' } })
    expect(m.targets().find((t) => t.launcherId === 'a')!.replicas.map((r) => [r.launcherId, r.idle])).toEqual([['a', true], ['b', true], ['c', false]])
    const run = m.start({ launcherId: 'a', build, options: { noDraftField: 'draft', referenceId: 'model-a-old' } })
    expect(run.replicas.map((r) => r.launcherId)).toEqual(['a', 'b'])
    const end = await finish(m, run.id)
    expect(end.status).toBe('done')
    expect(end.error).toBeNull()
    expect(Object.fromEntries(end.stages.map((s) => [s.id, s.status]))).toEqual({ prepare: 'done', speed: 'done', gates: 'done', quality: 'done', 'tool-eval': 'done', load: 'skipped', tier2: 'done', cleanup: 'done' })
    expect(end.stages.find((s) => s.id === 'load')!.detail).toBe('AIPerf not installed')
    expect(end.stages.find((s) => s.id === 'gates')!.detail).toBe('exact pass, reuse pass, needle pass')
    expect(end.replicas.map((r) => [r.state, r.hash !== null])).toEqual([['stopped', true], ['stopped', true]])
    expect(stop.mock.calls.map((c) => c[0]).sort()).toEqual(['a', 'b'])
    expect(runAll.mock.calls[0][0].replicas.map((r) => r.name)).toEqual(['n1', 'n2'])
    const recs = results.list('model-a-1x')
    expect(recs.map((r) => r.kind).sort()).toEqual(['gate', 'gate', 'gate', 'quality', 'speed', ...Array(8).fill('tier2'), 'tool-eval'])
    expect(recs.every((r) => r.suiteRunId === run.id && r.settings.hosts.length > 0 && r.settings.client && r.settings.workload)).toBe(true)
    const gpqa = recs.find((r) => r.kind === 'tier2' && r.result.test === 'gpqa')!
    expect(gpqa.result.pair).toEqual({ p: 1, a_wins: 1, b_wins: 0, matched: 2 })
    // and they land on the leaderboard by themselves
    const [row] = mergeResults([], recs)
    expect(row.gates?.exact?.status).toBe('pass')
    expect(row.tier2.categories.overall?.mean).toBe(0.8)
    expect(row.speed.decode1).toBeDefined()
    expect(row.speed.prose1?.settings).toContain('prose workload, total, T=1')
    expect(row.quick.toolEval?.value).toBe(100)
  })

  it('NEGATIVE CONTROL: a broken build fails its exact gate and Tier 2 never starts', async () => {
    fakeServers({ broken: ['n1'] })
    const { m, runAll, results } = setup([launcher('a', ['n1'])])
    const end = await finish(m, m.start({ launcherId: 'a', build, options: { noDraftField: 'draft' } }).id)
    const st = Object.fromEntries(end.stages.map((s) => [s.id, s]))
    expect(st.gates.status).toBe('failed')
    expect(st.gates.detail).toMatch(/a gate failed \(exact fail/)
    expect(st.tier2.status).toBe('skipped')
    expect(runAll).not.toHaveBeenCalled()
    expect(end.error).toMatch(/Gates/)
    const [row] = mergeResults([], results.list())
    expect(row.gates?.exact?.status).toBe('fail')
    expect(row.tier2.tests).toEqual({})
  })

  it('drops a replica whose greedy reply differs (another build) from Tier 2', async () => {
    fakeServers({ odd: ['n2'] })
    const { m, runAll } = setup([launcher('a', ['n1']), launcher('b', ['n2'])])
    const end = await finish(m, m.start({ launcherId: 'a', build }).id)
    expect(end.replicas[1].state).toBe('stopped')
    expect(end.replicas[1].detail).toMatch(/differs from the first replica/)
    expect(runAll.mock.calls[0][0].replicas.map((r) => r.name)).toEqual(['n1'])
  })

  it('refuses a launcher without a library model, or one whose nodes are busy', () => {
    fakeServers()
    const { m } = setup([launcher('a', ['n1'], { model: null }), launcher('b', ['n2'])], { busy: { n2: 'n2 is serving another model' } })
    expect(() => m.start({ launcherId: 'a', build })).toThrow(/No library model/)
    expect(() => m.start({ launcherId: 'b', build })).toThrow(/serving another model/)
  })

  it('a restart leaves the run interrupted; resume carries on and keeps finished stages', async () => {
    fakeServers()
    const db = new FleetDb(':memory:')
    const first = setup([launcher('a', ['n1'])], { db })
    const run = first.m.start({ launcherId: 'a', build, options: { stages: ['speed'] } })
    await finish(first.m, run.id)
    // a run recorded as running when SparkMan comes back up
    db.db.prepare('UPDATE suite_runs SET data = ? WHERE id = ?').run(JSON.stringify({ ...first.m.get(run.id)!, status: 'running', stages: first.m.get(run.id)!.stages.map((s) => (s.id === 'cleanup' ? { ...s, status: 'running' } : s)) }), run.id)
    const second = setup([launcher('a', ['n1'])], { db })
    const r = second.m.get(run.id)!
    expect(r.status).toBe('interrupted')
    expect(r.stages.find((s) => s.id === 'speed')!.status).toBe('done')
    const again = await finish(second.m, second.m.resume(run.id).id)
    expect(again.status).toBe('done')
    expect(second.results.list().filter((x) => x.kind === 'speed')).toHaveLength(1)
  })

  it('replicas are launchers with the same library entry, script and folder name, on other nodes', () => {
    const a = launcher('a', ['n1'])
    const all = [a, launcher('b', ['n2']), launcher('c', ['n3'], { startScript: 'other.sh' }), launcher('d', ['n1']), launcher('e', ['n5', 'n6']), launcher('f', ['n7'], { archived: true })]
    expect(replicasOf(a, all).map((l) => l.id)).toEqual(['a', 'b'])
  })

  it('estimates a stage from past runs of builds with as many Sparks, else from the measured defaults', async () => {
    fakeServers()
    const { m } = setup([launcher('a', ['n1'])])
    expect(m.estimate('speed', 1, 1)).toBe(13 * 60_000)
    await finish(m, m.start({ launcherId: 'a', build, options: { stages: ['speed'] } }).id)
    expect(m.estimate('speed', 1, 1)).toBeLessThan(60_000)
    expect(m.estimate('speed', 4, 1)).toBe(23 * 60_000)
  })
})

describe('stored flags', () => {
  it('never keep a credential', () => {
    const text = ['export HF_TOKEN=hf_abcdefghijklmnopqrstuvwx', 'TOKEN=abc', 'API_KEY = sk-123', 'NAME=model-a', 'python serve.py --api-key s3cret --port 8000', 'echo hf_ABCDEFGHIJKLMNOPQRSTUVWXYZ'].join('\n')
    expect(redactSecrets(text).split('\n')).toEqual(['export HF_TOKEN=<redacted>', 'TOKEN=<redacted>', 'API_KEY = <redacted>', 'NAME=model-a', 'python serve.py --api-key <redacted> --port 8000', 'echo <redacted>'])
  })
})
