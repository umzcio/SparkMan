// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Deployment, DeploymentWork, JobInfo } from '../../src/api/types.ts'
import { GatewayDb, type RequestRow } from '../gateway/store.ts'
import { FleetDb } from './db.ts'
import { DeploymentUses, type UseHost } from './deployment-use.ts'
import { EngineStats, type EngineReading } from './engine-stats.ts'
import { EngineUsage } from './engine-usage.ts'

const MIN = 60_000
const T0 = Date.UTC(2026, 10, 8, 12, 0, 0)

const deployment = (id: string, over: Partial<Deployment> = {}): Deployment => ({
  id, model: id, displayName: id, engine: 'vLLM', quant: '', replicas: [{ id: `${id}-r0`, nodeIds: ['spark-01'] }], status: 'serving', contextLength: 0, port: 8000,
  memoryGBPerNode: 0, createdAt: T0 - 60 * MIN, tokensPerSec: 0, tokensPerSecFrom: 'engine', requestsPerSec: 0, ...over,
})
const job = (id: string, pid: number, over: Partial<JobInfo> = {}): JobInfo => ({ id, name: `job ${id}`, project: 'p', command: [], pid, startedAt: T0 - 30 * MIN, state: 'running', outputBytes: 0, ...over })

function setup(over: { deployments?: Deployment[]; servers?: Record<string, string[]>; own?: { deploymentId: string; work: DeploymentWork }[] } = {}) {
  let now = T0
  const db = new FleetDb(':memory:')
  const gw = new GatewayDb(':memory:')
  const engineUsage = new EngineUsage(db.db)
  const engineStats = new EngineStats(db.db)
  const jobs: JobInfo[] = []
  /** what each process is connected to right now */
  const connected = new Map<number, string[]>()
  const host: UseHost = {
    deployments: {
      list: () => over.deployments ?? [deployment('a'), deployment('b')],
      servers: () => new Map(Object.entries(over.servers ?? { '10.0.0.11:8000': ['a'], '10.0.0.12:8000': ['b'] })),
      engineUsage, engineStats,
    },
    jobs: { list: () => jobs, query: vi.fn(async () => ({ running: jobs.filter((j) => j.state === 'running') })) as unknown as NonNullable<UseHost['jobs']>['query'] },
    own: () => over.own ?? [],
  }
  const make = () => new DeploymentUses(host, gw, { now: () => now, connections: (pids) => new Map(pids.map((p) => [p, new Set(connected.get(p))])) })
  const key = (name: string) => gw.createKey(name, null).key.id
  const call = (r: Partial<RequestRow>) => gw.addRequest({ ts: now - 1000, keyId: null, model: 'a', deploymentId: 'a', nodeId: 'spark-01', path: '/v1/chat/completions', status: 200, latencyMs: 1000, ttftMs: 100, promptTokens: 0, cachedTokens: 0, completionTokens: 0, error: null, ...r })
  let uses = make()
  return {
    gw, jobs, connected, engineUsage, engineStats, host, key, call,
    at: (t: number) => { now = t },
    pass: (ms: number) => { now += ms },
    restart: () => { uses = make() },
    watch: () => uses.watch(),
    /** the answer for one deployment; a few seconds after the one before, which is kept that long */
    of: async (id: string) => {
      now += 5000
      return (await uses.list()).find((u) => u.deploymentId === id)!
    },
    list: () => uses.list(),
  }
}

describe('DeploymentUses: jobs', () => {
  it('names the job connected to a deployment’s server, with its progress, and leaves the others alone', async () => {
    const s = setup()
    s.jobs.push(job('one', 100, { progress: { done: 3, total: 89 } }), job('two', 200), job('ended', 300, { state: 'done' }), job('suite', process.pid))
    s.connected.set(100, ['10.0.0.11:8000', '10.0.0.99:22']).set(300, ['10.0.0.12:8000']).set(process.pid, ['10.0.0.11:8000', '10.0.0.12:8000'])
    s.watch()
    expect((await s.of('a')).work).toEqual([{ kind: 'job', id: 'one', name: 'job one', startedAt: T0 - 30 * MIN, progress: { done: 3, total: 89 }, jobId: 'one' }])
    // an ended job, and a full suite (its process is SparkMan's own, connected to every engine)
    expect((await s.of('b')).work).toEqual([])
  })

  it('keeps a job between two requests, until an hour without one, and lets it go when it ends', async () => {
    const s = setup()
    s.jobs.push(job('one', 100))
    s.connected.set(100, ['10.0.0.11:8000'])
    s.watch()
    s.connected.clear()
    s.pass(50 * MIN)
    s.watch()
    expect((await s.of('a')).work).toHaveLength(1)
    s.pass(11 * MIN)
    s.watch()
    expect((await s.of('a')).work).toEqual([])
    s.connected.set(100, ['10.0.0.11:8000'])
    s.watch()
    s.jobs[0].state = 'done'
    s.watch()
    expect((await s.of('a')).work).toEqual([])
  })

  it('follows a job that goes on to another model, and shows both while it talks to both', async () => {
    const s = setup()
    s.jobs.push(job('one', 100))
    s.connected.set(100, ['10.0.0.11:8000'])
    s.watch()
    s.connected.set(100, ['10.0.0.12:8000'])
    s.pass(5 * MIN)
    s.watch()
    expect([(await s.of('a')).work.length, (await s.of('b')).work.length]).toEqual([1, 1])
    s.pass(6 * MIN)
    s.watch()
    expect([(await s.of('a')).work.length, (await s.of('b')).work.length]).toEqual([0, 1])
  })

  it('doesn’t guess which of several models behind one port a job uses', async () => {
    const s = setup({ servers: { '10.0.0.11:11434': ['a', 'b'] } })
    s.jobs.push(job('one', 100))
    s.connected.set(100, ['10.0.0.11:11434'])
    s.watch()
    expect((await s.of('a')).work).toEqual([])
    // nothing to say about any job, so none is read
    expect(s.host.jobs!.query).not.toHaveBeenCalled()
  })

  it('puts SparkMan’s own runs beside the jobs, the oldest first', async () => {
    const work: DeploymentWork = { kind: 'suite', id: 'run', name: 'Full suite: x', startedAt: T0 - 90 * MIN, progress: null, jobId: 'job-x' }
    const s = setup({ own: [{ deploymentId: 'a', work }] })
    s.jobs.push(job('one', 100))
    s.connected.set(100, ['10.0.0.11:8000'])
    s.watch()
    expect((await s.of('a')).work.map((w) => w.id)).toEqual(['run', 'one'])
    expect((await s.of('b')).work).toEqual([])
  })
})

describe('DeploymentUses: requests', () => {
  it('names who came through the gateway in the last hour, the latest first', async () => {
    const s = setup()
    const [laptop, phone] = [s.key('laptop'), s.key('phone')]
    s.call({ keyId: laptop, ts: T0 - 20 * MIN, latencyMs: 2000 })
    s.call({ keyId: laptop, ts: T0 - 12 * MIN, latencyMs: 2000 })
    // it began over an hour ago and ended within it
    s.call({ keyId: phone, ts: T0 - 70 * MIN, latencyMs: 65 * MIN })
    s.call({ keyId: phone, ts: T0 - 90 * MIN })
    s.call({ keyId: phone, ts: T0 - 3 * MIN, deploymentId: 'b', status: 500 })
    // an unknown model: no deployment had it
    s.call({ keyId: phone, deploymentId: null })
    s.gw.revokeKey(phone)
    const a = await s.of('a')
    expect(a.callers).toEqual([{ keyId: phone, name: 'phone', requests: 1, lastAt: T0 - 5 * MIN }, { keyId: laptop, name: 'laptop', requests: 2, lastAt: T0 - 12 * MIN + 2000 }])
    expect(a).toMatchObject({ requests: 3, direct: null, lastUsedAt: T0 - 5 * MIN })
    expect((await s.of('b')).callers).toHaveLength(1)
  })

  const counts = (requests: number, generated = requests * 100) => ({ prompt: requests * 10, cached: 0, generated, requests })

  it('counts what skipped the gateway, and remembers across a restart when an engine was last busy', async () => {
    const s = setup()
    s.engineUsage.record('a', 'a', T0 - 40 * MIN, counts(100))
    s.engineUsage.record('a', 'a', T0 - 30 * MIN, counts(107))
    expect((await s.of('a'))).toMatchObject({ callers: [], requests: 7, direct: { requests: 7, lastAt: T0 - 30 * MIN + 30_000 }, lastUsedAt: T0 - 30 * MIN })
    s.pass(5 * 60 * MIN)
    s.engineUsage.record('a', 'a', T0 + 5 * 60 * MIN, counts(107))
    expect((await s.of('a'))).toMatchObject({ requests: 0, direct: null, lastUsedAt: T0 - 30 * MIN })
    expect(new EngineUsage((s.engineUsage as unknown as { db: ConstructorParameters<typeof EngineUsage>[0] }).db).lastBusy('a')).toBe(T0 - 30 * MIN)
    expect(s.engineUsage.lastBusy('b')).toBeNull()
  })

  it('doesn’t take a gateway request for a direct one when a new slot starts between the engine’s count and the gateway’s', async () => {
    const s = setup()
    const laptop = s.key('laptop')
    s.engineUsage.record('a', 'a', T0 - 10 * MIN - 15_000, counts(0))
    s.engineUsage.record('a', 'a', T0 - 10 * MIN - 1, counts(1))
    s.call({ keyId: laptop, ts: T0 - 10 * MIN - 900, latencyMs: 1000 })
    expect(await s.of('a')).toMatchObject({ requests: 1, direct: null })
    // one more straight to the engine is still seen
    s.engineUsage.record('a', 'a', T0 - 5 * MIN, counts(2))
    expect(await s.of('a')).toMatchObject({ requests: 2, direct: { requests: 1 } })
  })

  it('knows after a restart when an engine without a counter was last used', async () => {
    const s = setup({ deployments: [deployment('a', { engine: 'Ollama', tokensPerSecFrom: 'gateway' })] })
    s.call({ keyId: s.key('laptop'), ts: T0 - 3 * 24 * 60 * MIN, latencyMs: 1000 })
    s.restart()
    expect(await s.of('a')).toMatchObject({ callers: [], requests: 0, lastUsedAt: T0 - 3 * 24 * 60 * MIN + 1000 })
  })
})

describe('DeploymentUses: speed over the last hour', () => {
  const reading = (generated: number): EngineReading => ({
    running: 1, waiting: 0, background: null, kv: 0, generated,
    counters: { prompt: 0, cached: 0, drafted: 0, accepted: 0, ttft_sum: 0, ttft_count: 0, requests: 0, failed: 0, refused: 0, client_left: 0, preempted: 0 },
  })

  it('gives a value a minute up to the newest reading, and null where the engine wasn’t read', async () => {
    const s = setup()
    // read every 15 s from 12 to 2 minutes ago at 20 tok/s, then nothing until the last 45 s at 40
    let generated = 0
    for (let t = T0 - 12 * MIN; t <= T0 - 2 * MIN; t += 15_000) s.engineStats.record('a', t, reading((generated += 300)))
    s.engineStats.record('a', T0 - 45_000, null)
    for (let t = T0 - 45_000; t <= T0 - 15_000; t += 15_000) s.engineStats.record('a', t, reading((generated += 600)))
    const { speed } = await s.of('a')
    expect(speed).toHaveLength(60)
    // the minute that has just begun has no reading yet, so the line ends with the one before
    expect(speed.slice(-3)).toEqual([20, 20, 40])
    expect(speed.slice(0, 48).every((v) => v === null)).toBe(true)
    expect(speed.slice(48, 58).every((v) => v === 20)).toBe(true)
    // one the others were read without has a gap at the end, not a line that stops short of now
    s.pass(5 * MIN)
    s.engineStats.record('b', T0 + 5 * MIN - 15_000, reading(1))
    s.engineStats.record('b', T0 + 5 * MIN, reading(151))
    expect((await s.of('a')).speed.slice(-5)).toEqual([null, null, null, null, null])
    expect((await s.of('b')).speed.at(-1)).toBe(10)
  })

  it('takes it from the gateway’s finished replies for an engine without a counter', async () => {
    const s = setup({ deployments: [deployment('a', { engine: 'Ollama', tokensPerSecFrom: 'gateway' }), deployment('b', { tokensPerSecFrom: 'pending' })] })
    s.call({ keyId: s.key('laptop'), ts: T0 - 10 * MIN, completionTokens: 1200 })
    const { speed } = await s.of('a')
    expect(speed.filter((v) => v !== 0)).toEqual([20])
    expect(speed[49]).toBe(20)
    expect((await s.of('b')).speed.every((v) => v === null)).toBe(true)
  })

  it('answers everyone who asks within a few seconds from one reading', async () => {
    const s = setup()
    const first = s.list()
    s.pass(1000)
    expect(s.list()).toBe(first)
    s.pass(4000)
    expect(s.list()).not.toBe(first)
  })
})
