// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { BenchResultRecord, LbBuild, LbTestScore } from '../../src/api/types.ts'
import { categories, mergeResults } from '../../src/lib/leaderboard-merge.ts'
import { FleetDb } from '../fleet/db.ts'
import { LeaderboardService } from './leaderboard.ts'
import { LogoCache } from './logos.ts'
import { ResultsStore, resultProblem } from './results.ts'

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'lb-test-'))

function record(over: Partial<BenchResultRecord> = {}): Omit<BenchResultRecord, 'id'> {
  return {
    build: { id: 'model-a-1x', name: 'Model A 1×', baseModel: 'Model A', origin: 'ours', quant: 'NVFP4', engine: 'vLLM', sparks: 1 },
    suiteRunId: 'suite-1',
    kind: 'speed',
    startedAt: Date.parse('2026-12-01T10:00:00Z'),
    finishedAt: Date.parse('2026-12-01T10:12:00Z'),
    settings: {
      launcherId: 'ln-1', launcherName: 'Model A', modelKey: 'Org__model-a', model: 'model-a', engine: 'vLLM', engineCommit: 'abc1234', image: null, flags: 'TP=1',
      hosts: ['node-1'], tp: 1, streams: 4, workload: 'prose/code/count, 256 tokens, 3 reps', client: 'SparkMan speed suite 1',
    },
    result: {
      decode: [
        { temperature: 0, workload: 'code', streams: 1, tokS: 50.123, perStream: 50.1, reps: [50, 50.1, 50.2] },
        { temperature: 0, workload: 'code', streams: 4, tokS: 150, perStream: 37.5, reps: [149, 150, 151] },
        { temperature: 0.7, workload: 'code', streams: 1, tokS: 40, perStream: 40, reps: [40, 40, 40] },
      ],
      prefill: [{ size: 8192, tokS: 3000, ttftS: 2.73, prompt: 8200, cached: 0 }],
    },
    ...over,
  }
}

const score = (mean: number, n = 100): LbTestScore => {
  const se = Math.sqrt((mean * (1 - mean)) / n)
  return { mean, lo: mean - 1.96 * se, hi: mean + 1.96 * se, n, errored: 0, date: '2026-12-01', label: 'x', suite: '2026.11-2', source: { file: 'f' } }
}

function seedBuild(id: string): LbBuild {
  return {
    id, name: id, baseModel: 'Model A', family: 'Model A', origin: 'ours', quant: 'NVFP4', quantDetail: '', engine: 'vLLM', sparks: 1, measured: '2026-11-01', firstMeasured: '2026-11-01',
    tier2: { tests: {}, categories: {} }, speed: {}, quick: {}, extra: [], history: [], links: [], notes: [], org: { id: 'org-a', name: 'Org A', logo: 'org-a.webp' },
    ran: { t2First: null, t2Last: null, speedFirst: null, speedLast: null },
  }
}

describe('results store', () => {
  it('round-trips a full-suite record with every settings field and keeps history in order', () => {
    const store = new ResultsStore(new FleetDb(':memory:'))
    const a = store.add(record())
    const b = store.add(record({ finishedAt: Date.parse('2026-12-02T10:00:00Z'), startedAt: Date.parse('2026-12-02T09:00:00Z') }))
    expect(store.get(a.id)).toEqual(a)
    expect(store.list('model-a-1x').map((r) => r.id)).toEqual([a.id, b.id])
    expect(store.get(a.id)!.settings).toEqual(record().settings)
    expect(store.count()).toBe(2)
  })

  it('refuses a record without its settings or hosts (negative controls)', () => {
    const store = new ResultsStore(new FleetDb(':memory:'))
    expect(() => store.add({ ...record(), settings: undefined as never })).toThrow(/settings/)
    expect(() => store.add(record({ settings: { ...record().settings, hosts: [] } }))).toThrow(/hosts/)
    expect(() => store.add(record({ settings: { ...record().settings, workload: '' } }))).toThrow(/workload/)
    expect(() => store.add(record({ settings: { ...record().settings, client: ' ' } }))).toThrow(/harness/)
    expect(resultProblem(record({ build: { ...record().build, id: 'Bad Id' } }))).toMatch(/Build id/)
    expect(resultProblem(record({ kind: 'nope' as never }))).toMatch(/Unknown result kind/)
    expect(store.count()).toBe(0)
  })
})

describe('merge', () => {
  it('takes T=0 code-workload decode and 8K prefill from a speed result, with its settings and hosts', () => {
    const [b] = mergeResults([seedBuild('model-a-1x')], [{ ...record(), id: 'r1' }])
    expect(b.speed.decode1?.value).toBe(50.12)
    expect(b.speed.decode4?.value).toBe(150)
    expect(b.speed.decode2).toBeUndefined()
    expect(b.speed.prefill8k?.value).toBe(3000)
    expect(b.speed.ttft?.value).toBe(2730)
    expect(b.speed.decode1?.settings).toMatch(/T=0/)
    expect(b.speed.decode1?.source.file).toBe('SparkMan result r1')
    expect(b.hosts?.hosts).toEqual(['node-1'])
    expect(b.ran.speedLast).toBe('2026-12-01')
    expect(b.history.at(-1)?.what).toBe('Speed suite')
    expect(b.results).toEqual(['r1'])
  })

  it('takes prose at T=1 beside code at T=0, and an older suite result without it leaves it empty', () => {
    const at = (temperature: number, workload: string, streams: number, tokS: number) => ({ temperature, workload, streams, tokS, perStream: tokS / streams, reps: [tokS, tokS, tokS] })
    const r = record()
    const decode = [at(0, 'code', 1, 90), at(0, 'prose', 1, 53), at(0.7, 'prose', 1, 49), at(1, 'prose', 1, 44.444), at(1, 'prose', 4, 120)]
    const [b] = mergeResults([seedBuild('model-a-1x')], [{ ...r, id: 'r1', result: { ...r.result, decode } }])
    expect([b.speed.decode1?.value, b.speed.prose1?.value, b.speed.prose2?.value, b.speed.prose4?.value]).toEqual([90, 44.44, undefined, 120])
    expect(b.speed.prose1?.settings).toMatch(/^1 stream, prose workload, total, T=1, median of 3\./)
    expect(b.hosts?.speed?.prose1?.hosts).toEqual(['node-1'])
    const [old] = mergeResults([seedBuild('model-a-1x')], [{ ...record(), id: 'r1' }])
    expect(Object.keys(old.speed).filter((k) => k.startsWith('prose'))).toEqual([])
  })

  it('makes a new row for a build the seed lacks, and the newest result of a part wins', () => {
    const older = { ...record({ build: { ...record().build, id: 'new-build' } }), id: 'r1' }
    const newer = { ...older, id: 'r2', finishedAt: older.finishedAt + 86_400_000, result: { ...older.result, decode: [{ temperature: 0, workload: 'code', streams: 1, tokS: 60, perStream: 60, reps: [60] }] } }
    const out = mergeResults([seedBuild('model-a-1x')], [newer, older])
    const b = out.find((x) => x.id === 'new-build')!
    expect(b.speed.decode1?.value).toBe(60)
    expect(b.history).toHaveLength(2)
    expect(out.find((x) => x.id === 'model-a-1x')!.speed).toEqual({})
  })

  it('a failed gate shows as failed, never as a pass', () => {
    const [b] = mergeResults([seedBuild('model-a-1x')], [{ ...record({ kind: 'gate', result: { gate: 'exact', status: 'fail', detail: '1 of 5 prompts differ' } }), id: 'g1' }])
    expect(b.gates?.exact?.status).toBe('fail')
    const [u] = mergeResults([seedBuild('model-a-1x')], [{ ...record({ kind: 'gate', result: { gate: 'exact', status: 'unverifiable', detail: 'no draft field' } }), id: 'g2' }])
    expect(u.gates?.exact?.status).toBe('unverifiable')
  })

  it('computes Tier 2 categories only when every test of the category is in, with the combined interval', () => {
    const tests = { gpqa: score(0.8), mmlu_pro: score(0.7), aime2025: score(0.6) }
    const c = categories(tests)
    expect(c.reasoning?.mean).toBeCloseTo(0.7, 4)
    const se = Math.sqrt([0.8, 0.7, 0.6].reduce((a, m) => a + (m * (1 - m)) / 100, 0)) / 3
    expect(c.reasoning!.hi - c.reasoning!.lo).toBeCloseTo(2 * 1.96 * se, 3)
    expect(c.overall).toBeUndefined()
    expect(c.tools).toBeUndefined()
  })
})

describe('leaderboard service', () => {
  function setup(seed?: unknown, hosts?: unknown) {
    const dir = tmp()
    if (seed) writeFileSync(path.join(dir, 'seed.json'), JSON.stringify(seed))
    if (hosts) writeFileSync(path.join(dir, 'site-hosts.json'), JSON.stringify(hosts))
    const results = new ResultsStore(new FleetDb(':memory:'))
    const logos = new LogoCache(path.join(dir, 'logos'), { fetch: vi.fn(async () => new Response('', { status: 404 })) as unknown as typeof fetch })
    const svc = new LeaderboardService({ dir, results, logos, groups: () => [{ id: 'g1', nodeIds: ['node-1', 'node-2'], label: 'Group one' }] })
    return { svc, results, logos, dir }
  }

  it('serves the seed with hosts from the local host file and groups from the fleet config', () => {
    const { svc } = setup(
      { generated: '2026-12-16', suite: '2026.11-2', builds: [seedBuild('model-a-1x')], pairs: {} },
      { builds: { 'model-a-1x': { hosts: ['node-2'], tier2: {} } } },
    )
    const lb = svc.get()
    expect(lb.builds).toHaveLength(1)
    expect(lb.builds[0].hosts).toEqual({ hosts: ['node-2'], tier2: {}, groups: ['g1'] })
    expect(lb.groups).toEqual({ g1: ['node-1', 'node-2'] })
    expect(lb.groupLabels).toEqual({ g1: 'Group one' })
    expect(lb.seedProblem).toBeNull()
  })

  it('without a seed it serves stored results only and says why', () => {
    const { svc, results } = setup()
    expect(svc.get().builds).toEqual([])
    expect(svc.get().seedProblem).toMatch(/seed.json not found/)
    results.add(record())
    const lb = svc.get()
    expect(lb.builds.map((b) => b.id)).toEqual(['model-a-1x'])
    expect(lb.builds[0].hosts?.groups).toEqual(['g1'])
    expect(lb.resultCount).toBe(1)
  })

  it('a stored result changes its build row', () => {
    const { svc, results } = setup({ builds: [seedBuild('model-a-1x')] })
    expect(svc.get().builds[0].speed.decode1).toBeUndefined()
    results.add(record())
    expect(svc.get().builds[0].speed.decode1?.value).toBe(50.12)
  })

  it('pairs a stored Tier 2 run with its reference per test and per category, the reference read from its result files', () => {
    const { svc, results, dir } = setup({ builds: [{ ...seedBuild('ref'), tier2: { tests: {}, categories: {} } }] })
    const ref = seedBuild('ref')
    for (const t of ['gpqa', 'mmlu_pro', 'aime2025'] as const) {
      const f = path.join(dir, `${t}.jsonl`)
      writeFileSync(f, ['a', 'b', 'c'].map((id) => JSON.stringify({ id, score: 0 }) + '\n').join(''))
      ref.tier2.tests[t] = { ...score(0.5), source: { file: f } }
      results.add(record({ kind: 'tier2', result: { test: t, score: score(0.9), items: { a: 1, b: 1, c: 0 }, reference: 'ref', pair: { p: 0.5, a_wins: 2, b_wins: 0, matched: 3 } } }))
    }
    writeFileSync(path.join(dir, 'seed.json'), JSON.stringify({ builds: [ref] }))
    const lb = svc.get()
    expect(lb.pairs['model-a-1x|ref'].gpqa).toEqual({ p: 0.5, a_wins: 2, b_wins: 0, matched: 3 })
    // 3 tests x (2 wins, 1 tie): 6 wins, 0 losses over 9 matched items
    expect(lb.pairs['model-a-1x|ref']['cat:reasoning']).toEqual({ p: 0.03125, a_wins: 6, b_wins: 0, matched: 9 })
    expect(lb.pairs['model-a-1x|ref']['cat:overall']).toBeUndefined()
  })

  it('points org logos at the cache, never at Hugging Face; no cached logo = no URL', () => {
    const { svc, dir } = setup({ builds: [seedBuild('model-a-1x')] })
    expect(svc.get().builds[0].org).toEqual({ id: 'org-a', name: 'Org A', logo: null })
    mkdirSync(path.join(dir, 'logos'), { recursive: true })
    writeFileSync(path.join(dir, 'logos', 'org-a.webp'), 'RIFF')
    writeFileSync(path.join(dir, 'logos', 'index.json'), JSON.stringify({ 'org-a': { file: 'org-a.webp', contentType: 'image/webp', sourceUrl: null, apiUrl: '', fetched: '2026-12-16' } }))
    expect(svc.get().builds[0].org?.logo).toBe('/api/fleet/leaderboard/logos/org-a')
  })
})

describe('logo cache', () => {
  const api = (avatar: string) => new Response(JSON.stringify({ avatarUrl: avatar }), { headers: { 'content-type': 'application/json' } })
  const img = (type: string, bytes = 10) => new Response(new Uint8Array(bytes), { headers: { 'content-type': type } })

  it('fetches an org avatar once and serves it from disk after', async () => {
    const f = vi.fn().mockResolvedValueOnce(api('https://cdn.example/a.png')).mockResolvedValueOnce(img('image/png'))
    const c = new LogoCache(tmp(), { fetch: f as unknown as typeof fetch, now: () => new Date('2026-12-16T00:00:00Z') })
    await c.ensure('org-a')
    expect(c.file('org-a')).toMatchObject({ contentType: 'image/png' })
    expect(existsSync(c.file('org-a')!.path)).toBe(true)
    await c.ensure('org-a')
    expect(f).toHaveBeenCalledTimes(2)
    expect(c.index()['org-a']).toMatchObject({ sourceUrl: 'https://cdn.example/a.png', fetched: '2026-12-16' })
  })

  it('a 404 means not an organization: no avatar request, initials', async () => {
    const f = vi.fn().mockResolvedValue(new Response('', { status: 404 }))
    const c = new LogoCache(tmp(), { fetch: f as unknown as typeof fetch })
    await c.ensure('someone')
    expect(f).toHaveBeenCalledTimes(1)
    expect(c.has('someone')).toBe(false)
    expect(c.index().someone.problem).toBe('not an organization')
    await c.ensure('someone')
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('a network error or a non-image answer leaves no logo (fallback to initials)', async () => {
    const c1 = new LogoCache(tmp(), { fetch: vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch })
    await c1.ensure('org-a')
    expect(c1.has('org-a')).toBe(false)
    expect(c1.index()['org-a'].problem).toBe('offline')
    const c2 = new LogoCache(tmp(), { fetch: vi.fn().mockResolvedValueOnce(api('https://cdn.example/a.svg')).mockResolvedValueOnce(img('image/svg+xml')) as unknown as typeof fetch })
    await c2.ensure('org-a')
    expect(c2.has('org-a')).toBe(false)
    expect(c2.index()['org-a'].problem).toMatch(/not a raster image/)
    const c3 = new LogoCache(tmp(), { fetch: vi.fn().mockResolvedValueOnce(api('http://plain.example/a.png')) as unknown as typeof fetch })
    await c3.ensure('org-a')
    expect(c3.index()['org-a'].problem).toBe('no avatar')
  })

  it('refuses org ids that could leave the cache folder', async () => {
    const f = vi.fn()
    const c = new LogoCache(tmp(), { fetch: f as unknown as typeof fetch })
    await c.ensure('../etc')
    expect(f).not.toHaveBeenCalled()
    expect(c.file('../etc')).toBeNull()
  })
})
