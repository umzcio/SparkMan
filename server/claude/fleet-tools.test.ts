// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Deployment, FleetNode, Incident, Job, Launcher, LogLine, LogQueryInput, MetricPoint } from '../../src/api/types.ts'
import type { FleetService } from '../fleet/service.ts'
import { redactFreeText } from '../redact.ts'
import { FLEET_TOOLS, fleetServer, fleetView, type FleetView } from './fleet-tools.ts'

const NOW = Date.parse('2026-01-31T15:00:00')
const MIN = 60_000

const node = (id: string, over: Partial<FleetNode> = {}): FleetNode => ({
  id, hostname: id, model: 'DGX Spark FE', ip: '10.0.0.1', status: 'online', drained: false, maintenance: false,
  os: { dgxOs: '7.6.0', kernel: '7.0', driver: '580', cuda: '13.0', uefi: '1' }, memoryGB: 131, cpuCores: 20, diskGB: 4000, assetTag: 'TAG-1', serial: 'SERIAL-1',
  bootedAt: NOW - 3 * 86_400_000, lastSeen: NOW, deploymentId: null, rack: { shelf: 1, slot: 2 }, groupId: null,
  live: { gpuUtil: 96, memUsedGB: 124, gpuPowerW: 40, gpuTempC: 62, acpiTempC: 60, cpuUtil: 3, diskUsedPct: 54, throttling: false }, ...over,
})
const deployment = { id: 'd1', model: 'org/big', displayName: 'Big model', engine: 'vLLM', quant: '', replicas: [{ id: 'r', nodeIds: ['spark-1', 'spark-2'] }], status: 'serving', contextLength: 262144, port: 8000, memoryGBPerNode: 100, createdAt: NOW - 60 * MIN, tokensPerSec: 52.4, tokensPerSecFrom: 'engine', requestsPerSec: 1, running: 3, waiting: 1, kvPct: 40 } as Deployment
const launcher = (name: string, over: Partial<Launcher> = {}) => ({ id: `ln-${name}`, name, nodeIds: ['spark-3'], dir: '/srv/secret-dir', startScript: 'start.sh --api-key hunter2', stopScript: null, notes: 'private note', state: 'idle', detail: null, models: [], lastStartedAt: NOW - 90 * MIN, archived: false, ...over }) as unknown as Launcher
const job = (over: Partial<Job> = {}): Job => ({ id: 'job-abc123-0a1b2c', name: 'Bench: big run', project: 'bench', startedAt: NOW - 90 * MIN, state: 'running', lastOutputAt: NOW - 2 * MIN, lastLine: 'task 12 of 89', ...over })
const line = (message: string): LogLine => ({ id: 'l1', ts: NOW - MIN, level: 'error', source: 'journald', host: 'spark-1', service: 'sshd', message, pattern: 'p', attributes: {} })
const incident = (over: Partial<Incident> = {}): Incident => ({ id: 'i1', title: 'Fan stalled', severity: 'critical', status: 'ongoing', nodeId: 'spark-1', ruleId: 'r', startedAt: NOW - 30 * MIN, resolvedAt: null, timeline: [{ ts: NOW, text: 'Reads 0 RPM' }], ...over })

function view(over: Partial<FleetView> = {}): FleetView {
  return {
    nodes: () => [node('spark-1'), node('spark-2'), node('spark-3', { status: 'offline', live: null, lastSeen: NOW - 5 * MIN })],
    processes: async () => [{ pid: 1, user: 'me', name: '/usr/bin/engine serve --api-key hunter2', engine: 'vLLM', gpuMemMiB: 102400 }],
    metrics: () => [50, 60, 70].map((gpuTempC, i) => ({ t: NOW - (3 - i) * MIN, gpuTempC, gpuUtil: null }) as unknown as MetricPoint),
    temperatures: () => ({ t: [], nodes: [{ id: 'spark-2', steps: [40, 50], avg: 45, high: 52, powerW: 20 }, { id: 'spark-1', steps: Array.from({ length: 24 }, (_, i) => (i === 0 || i === 1 ? null : 60)), avg: 60, high: 80, powerW: 38 }, { id: 'spark-3', steps: [], avg: null, high: null, powerW: null }] }),
    cooling: () => null,
    deployments: () => [deployment],
    uses: async () => [{ deploymentId: 'd1', work: [{ kind: 'job', id: 'job-abc123-0a1b2c', name: 'Bench: big run', startedAt: NOW, progress: null, jobId: 'job-abc123-0a1b2c' }], callers: [], direct: { requests: 9, lastAt: NOW }, requests: 9, lastUsedAt: NOW - MIN, speed: [null, 0, 50, 54] }],
    launchers: () => [launcher('Small model', { state: 'failed', detail: 'Not enough room on spark-3' }), launcher('Old one', { archived: true })],
    library: async () => [{ key: 'org__big', path: 'org/big', files: 12, bytes: 55.6e9, madeAt: '', kind: 'plain', repo: null, revision: null, problem: null }],
    jobs: async () => ({ running: [job()], finished: [job({ id: 'job-abc122-0a1b2c', name: 'Build', state: 'failed', exitCode: 2, endedAt: NOW - 60 * MIN, step: 'linking' })], matching: 7, total: 7, projects: [], day: {} as never, last: null }),
    job: async () => ({ job: { ...job(), command: ['run', '--api-key', 'hunter2'], pid: 1, outputBytes: 9 }, source: 'output', output: 'one\ntwo\n10%\r20%\r100%\nHF_TOKEN=hunter2\n', start: 0, offset: 9 }),
    logs: vi.fn(async (q: LogQueryInput) => ({ lines: [line('login with password=hunter22 failed')], histogram: [], total: 30, truncated: true, bands: [], from: q.window?.from ?? 0, to: NOW })),
    patterns: () => ({ groups: [{ pattern: 'p', level: 'error', service: 'sshd', sample: 'no more sessions', count: 12, firstTs: NOW - 10 * MIN, lastTs: NOW, isNew: true }], total: 12, compareFrom: null, from: 0, to: NOW }),
    logFields: () => ({ keys: [], values: { host: ['spark-1', 'spark-2'], level: ['error'] } }),
    incidents: () => [incident()],
    redact: redactFreeText,
    ...over,
  }
}

type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>
async function call(name: string, args: Record<string, unknown> = {}, v = view()) {
  const { instance } = fleetServer(v, { now: () => NOW })
  const tools = (instance as unknown as { _registeredTools: Record<string, { handler: Handler; annotations?: { readOnlyHint?: boolean } }> })._registeredTools
  const r = await tools[name].handler(args, {})
  return { text: r.content[0].text, isError: r.isError === true, tools }
}

describe('the fleet tools', () => {
  it('are five, and all say that they only read', async () => {
    const { tools } = await call('sparks')
    expect(Object.keys(tools).map((n) => `mcp__sparkman__${n}`)).toEqual(FLEET_TOOLS)
    for (const t of Object.values(tools)) expect(t.annotations?.readOnlyHint).toBe(true)
  })

  it('never show a key, a command line, or a launcher’s script and notes', async () => {
    const all = await Promise.all([call('sparks'), call('sparks', { spark: 'spark-1' }), call('models'), call('models', { show: 'launchers', name: 'model' }), call('jobs'), call('jobs', { id: 'job-abc123-0a1b2c' }), call('logs')])
    for (const { text } of all) expect(text).not.toMatch(/hunter|private note|secret-dir|start\.sh|SERIAL-1|10\.0\.0\.1/)
  })

  it('sparks: every one in a line, or one in full', async () => {
    const { text } = await call('sparks')
    expect(text).toContain('3 Sparks, 2 online.')
    expect(text).toContain('spark-1: online; GPU 96%, 62 °C, 40 W; memory 124 of 131 GB')
    expect(text).toContain('serves Big model (serving, on spark-1 + spark-2)')
    expect(text).toContain('spark-3: offline; no readings, last seen 5m ago; serves nothing')
    const one = (await call('sparks', { spark: 'SPARK-1' })).text
    expect(one).toContain('GPU programs: engine (vLLM) of me, 100 GiB')
    expect(one).toContain('GPU temperature: 60 °C on average, 50 to 70; over time: 50 60 70')
    expect(one).not.toContain('GPU use:')
    expect(one).toContain('Fan stalled (critical, spark-1)')
  })

  it('sparks: says which there are when a name fits none or several', async () => {
    for (const spark of ['spark', 'nowhere', ' ']) {
      const r = await call('sparks', { spark })
      expect(r.isError).toBe(true)
      expect(r.text).toContain('spark-1, spark-2, spark-3')
    }
    expect((await call('sparks', { spark: '-2' })).text).toContain('spark-2: online')
  })

  it('sparks: goes on when a Spark doesn’t answer', async () => {
    const r = await call('sparks', { spark: 'spark-3' }, view({ processes: async () => { throw new Error('no route') }, metrics: () => [] }))
    expect(r.isError).toBe(false)
    expect(r.text).toContain('couldn’t be read (no route)')
    expect(r.text).toContain('nothing recorded')
  })

  it('models: what is served, the launchers and the library', async () => {
    const { text } = await call('models')
    expect(text).toContain('Big model (model name org/big): serving on spark-1 + spark-2, port 8000; vLLM')
    expect(text).toContain('52.4 tokens/s, all requests together; 3 requests running, 1 waiting; KV cache 40% full')
    expect(text).toContain('9 requests, all straight to the engine')
    expect(text).toContain('while it worked 52 tokens/s on average, 50 to 54')
    expect(text).toContain('used by: job “Bench: big run” (job-abc123-0a1b2c)')
    expect(text).toContain('Small model: failed (Not enough room on spark-3)')
    const launchers = (await call('models', { show: 'launchers' })).text
    expect(launchers).toContain('1 launcher:')
    expect(launchers).not.toContain('Old one')
    expect((await call('models', { show: 'launchers', name: 'old' })).text).toContain('Old one: idle')
    expect((await call('models', { show: 'library', name: 'BIG' })).text).toContain('org/big: 55.6 GB, 12 files')
    expect((await call('models', { name: 'none such' })).text).toContain('Nothing that matches')
  })

  it('jobs: a list, or one with the end of its output', async () => {
    const { text } = await call('jobs')
    expect(text).toContain('Running (1):')
    expect(text).toContain('(1h 30m); last line, 2m ago: task 12 of 89')
    expect(text).toContain('Finished, the newest 1 of 7:')
    expect(text).toMatch(/failed; .*exit code 2; last step: linking/)
    const one = (await call('jobs', { id: 'job-abc123-0a1b2c', lines: 3 })).text
    expect(one).toContain('The last 3 lines of its output:\ntwo\n100%\nHF_TOKEN=<redacted>')
    expect((await call('jobs', { id: '../../etc/passwd' })).isError).toBe(true)
    // the end stays when it is long
    const long = (await call('jobs', { id: 'job-abc123-0a1b2c', lines: 200 }, view({ job: async () => ({ job: { ...job(), command: [], pid: 1, outputBytes: 9 }, source: 'log', output: `${'x'.repeat(490)}\n`.repeat(200) + 'the end', start: 0, offset: 9 }) }))).text
    expect(long.length).toBeLessThan(24_000)
    expect(long.endsWith('the end')).toBe(true)
  })

  it('temperatures: the warmest first, over time', async () => {
    const lines = (await call('temperatures')).text.split('\n')
    expect(lines[1]).toBe('spark-1: now 62; average 60, highest 80, 38 W on average; over time: – 60 60 60 60 60 60 60 60 60 60 60')
    expect(lines[2]).toContain('spark-2')
    expect(lines[3]).toBe('spark-3: nothing recorded')
  })

  it('logs: lines, look-alikes and incidents', async () => {
    const v = view()
    const { text } = await call('logs', { query: 'level:error', from: '2026-01-31T14:00', to: '2026-01-31T14:30', limit: 5 }, v)
    expect(text).toContain('30 lines from Jan 31, 2:00 PM to Jan 31, 2:30 PM, the newest 1, newest first:')
    expect(text).toContain('Jan 31, 2:59:00 PM error spark-1 sshd: login with password=<redacted> failed')
    expect(v.logs).toHaveBeenCalledWith({ query: 'level:error', range: '1h', limit: 5, window: { from: NOW - 60 * MIN, to: NOW - 30 * MIN } })
    expect((await call('logs', { show: 'patterns' })).text).toContain('12× error sshd')
    expect((await call('logs', { show: 'patterns' })).text).toContain('NEW')
    const incidents = (await call('logs', { show: 'incidents' }, view({ incidents: () => [incident(), incident({ id: 'i2', title: 'Hot', status: 'resolved', startedAt: NOW - 20 * MIN, resolvedAt: NOW - 10 * MIN }), incident({ id: 'i3', title: 'Long ago', status: 'resolved', startedAt: NOW - 900 * MIN, resolvedAt: NOW - 800 * MIN })] }))).text
    expect(incidents).toContain('Open now (1):')
    expect(incidents).toContain('Hot')
    expect(incidents).not.toContain('Long ago')
  })

  it('logs: says what can be asked for when nothing matches, and refuses times it can’t read', async () => {
    const none = await call('logs', { query: 'host:x' }, view({ logs: async () => ({ lines: [], histogram: [], total: 0, truncated: false, bands: [], from: 0, to: 0 }) }))
    expect(none.text).toContain('host: spark-1, spark-2')
    for (const args of [{ from: 'yesterday' }, { to: '2026-01-31T14:00' }, { from: '2026-01-31T14:00', to: '2026-01-30T14:00' }]) expect((await call('logs', args)).isError).toBe(true)
  })
})

it('works on a fleet without deployments, jobs or fans', async () => {
  const bare = { listNodes: () => [], alerts: { list: () => [] }, getTemperatures: () => ({ t: [], nodes: [] }), cooling: null, deployments: null, uses: null, jobs: null } as unknown as FleetService
  const v = fleetView(bare)
  expect((await call('models', {}, v)).text).toBe('No model is being served.')
  expect((await call('models', { show: 'library' }, v)).text).toBe('No library models.')
  expect((await call('jobs', {}, v)).text).toContain('keeps no jobs')
  expect((await call('temperatures', {}, v)).isError).toBe(false)
})

it('masks the keys SparkMan gave to engines, whatever they look like', () => {
  const launchers = { list: () => [{ id: 'a', engineKeySet: true }, { id: 'b', engineKeySet: false }], keys: { redact: (id: string, t: string) => (id === 'a' ? t.replaceAll('feedbeef', '<engine key>') : t.replaceAll('open', 'MASKED')) } }
  expect(fleetView({ deployments: { launchers } } as unknown as FleetService).redact('open with feedbeef')).toBe('open with <engine key>')
})
