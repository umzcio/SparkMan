// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { GatewayDb } from '../gateway/store.ts'
import { FleetDb } from './db.ts'
import { DeploymentManager, type DeployHost } from './deployments.ts'
import type { LauncherInput } from '../../src/api/types.ts'
import { cleanLog, engineOf, LOAD_TIMEOUT_MS, validateLauncher } from './launchers.ts'
import type { ModelDeployer } from '../models/deploy.ts'

const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } })
const RING: LauncherInput = { name: 'GLM ring', nodeIds: ['spark-01', 'spark-02', 'spark-03'], dir: '~/swap', startScript: 'up-glm.sh', stopScript: 'down-glm.sh', port: 8888, sudo: false, caps: ['tools'], maxOutput: null, notes: '' }

/** a head whose start script is alive/exited as the test says, and a port that answers when `serving` */
function setup() {
  let t = 1_000_000
  const proc = { alive: false, pid: false, exit: '' }
  let serving = false
  const nodes = ['spark-01', 'spark-02', 'spark-03', 'spark-04'].map((id, i) => ({ id, ip: `10.0.0.1${i + 1}`, status: 'online', drained: false, memoryGB: 128, memUsedGB: 4 }))
  const sh = vi.fn(async (_id: string, command: string, opts?: { input?: string }) => {
    const script = opts?.input ?? command
    if (script.includes('setsid')) {
      Object.assign(proc, { alive: true, pid: true, exit: '' })
      return { code: 0, stdout: 'started\n' }
    }
    if (script.includes('kill -TERM')) {
      Object.assign(proc, { alive: false, pid: false, exit: '' })
      serving = false
      return { code: 0, stdout: '0\n' }
    }
    if (script.includes('kill -0')) return { code: 0, stdout: `${proc.alive ? 1 : 0} ${proc.pid ? 'p' : '-'} ${proc.exit}\n` }
    if (script.startsWith('tail')) return { code: 0, stdout: '\x1b[32mINFO\x1b[0m loading\r 50%\r100%\nready\n' }
    return { code: 0, stdout: '' }
  })
  const host: DeployHost = {
    nodes: () => nodes,
    groups: () => [{ id: 'ring', nodeIds: ['spark-01', 'spark-02', 'spark-03'] }],
    sh,
    activity: vi.fn(),
    changed: vi.fn(),
  }
  const fetchMock = vi.fn(async (url: string) => {
    if (serving && url === 'http://10.0.0.11:8888/v1/models') return json({ data: [{ id: 'GLM-5.3-Flash', owned_by: 'tensorfold' }] })
    if (serving && url === 'http://10.0.0.11:8888/health') return json({ ok: true, context_length: 1048576 })
    throw new Error('ECONNREFUSED')
  })
  const gw = new GatewayDb(':memory:')
  const m = new DeploymentManager(host, new FleetDb(':memory:'), gw, { fetch: fetchMock as unknown as typeof fetch, now: () => t })
  return { m, gw, sh, host, proc, nodes, fetchMock, serve: (on: boolean) => (serving = on), advance: (ms: number) => (t += ms) }
}

describe('launchers', () => {
  it('validates what runs on the head', () => {
    const known = (id: string) => id.startsWith('spark-')
    expect(validateLauncher({ ...RING, dir: '~/swap/' }, known)).toMatchObject({ dir: '~/swap', nodeIds: RING.nodeIds })
    expect(() => validateLauncher({ ...RING, dir: '~/../etc' }, known)).toThrow(/Folder/)
    expect(() => validateLauncher({ ...RING, dir: 'swap' }, known)).toThrow(/Folder/)
    expect(() => validateLauncher({ ...RING, dir: '~/a;rm -rf' }, known)).toThrow(/Folder/)
    expect(() => validateLauncher({ ...RING, startScript: '../x.sh' }, known)).toThrow(/Start script/)
    expect(() => validateLauncher({ ...RING, startScript: 'x.sh; reboot' }, known)).toThrow(/Start script/)
    expect(() => validateLauncher({ ...RING, nodeIds: ['nope'] }, known)).toThrow(/Unknown node/)
    expect(() => validateLauncher({ ...RING, port: 0 }, known)).toThrow(/Port/)
    expect(() => validateLauncher({ ...RING, maxOutput: 1.5 }, known)).toThrow(/Max output/)
    expect(validateLauncher({ ...RING, maxOutput: 32768 }, known).maxOutput).toBe(32768)
    expect(() => validateLauncher({ ...RING, contextWindow: 0 }, known)).toThrow(/Context window/)
    expect(validateLauncher({ ...RING, contextWindow: 1048576 }, known).contextWindow).toBe(1048576)
    expect(validateLauncher(RING, known).contextWindow).toBeNull()
    expect(validateLauncher({ ...RING, stopScript: '  ' }, known).stopScript).toBeNull()
  })

  it('starts a ring detached, holds every node, and serves through the gateway once the port answers', async () => {
    const { m, gw, sh, serve } = setup()
    const l = m.launchers.create(RING)
    await m.startLauncher(l.id)
    const start = sh.mock.calls.find((c) => c[2]?.input?.includes('setsid'))!
    expect(start[0]).toBe('spark-01')
    expect(start[2]!.input).toContain(`D="$HOME"/'swap'`)
    expect(m.launchers.list()[0].state).toBe('starting')
    expect(m.nodeDeployment('spark-03')).toEqual({ deploymentId: l.id, groupId: `${l.id}-r0` })
    expect(m.nodeDeployment('spark-04').deploymentId).toBeNull()

    serve(true)
    await m.refresh()
    // TensorFold reports its window on /health, not /v1/models
    expect(m.launchers.list()[0]).toMatchObject({ state: 'serving', models: ['GLM-5.3-Flash'], engine: 'TensorFold', contextLength: 1048576 })
    expect(m.list().find((d) => d.launcherId === l.id)?.contextLength).toBe(1048576)
    const route = gw.routes().models['GLM-5.3-Flash']
    expect(route).toEqual([{ deploymentId: l.id, engine: 'TensorFold', baseUrl: 'http://10.0.0.11:8888/v1', nodeIds: RING.nodeIds, upstreamModel: 'GLM-5.3-Flash', contextLength: 1048576, maxOutput: null, caps: ['tools'], label: 'GLM ring' }])
    // discovery finds the same server on :8888; it's reported once, as the launcher
    expect(m.list().filter((d) => d.model === 'GLM-5.3-Flash')).toHaveLength(1)
    expect(m.list()[0]).toMatchObject({ launcherId: l.id, displayName: 'GLM ring', status: 'serving' })
  })

  it('falls back to the window you set when the engine reports none', async () => {
    const { m, gw, fetchMock, serve } = setup()
    // TensorFold's Zig engine: no max_model_len, no context_length on /health
    fetchMock.mockImplementation(async (url: string) => {
      if (url === 'http://10.0.0.11:8888/v1/models') return json({ data: [{ id: 'qwen3.8-flash-next', owned_by: 'tensorfold' }] })
      if (url === 'http://10.0.0.11:8888/health') return json({ status: 'ok', model: 'qwen3.8-flash-next' })
      throw new Error('ECONNREFUSED')
    })
    const l = m.launchers.create({ ...RING, contextWindow: 1048576 })
    await m.startLauncher(l.id)
    serve(true)
    await m.refresh()
    expect(m.launchers.list()[0]).toMatchObject({ state: 'serving', engine: 'TensorFold', contextLength: 1048576 })
    expect(gw.routes().models['qwen3.8-flash-next'][0].contextLength).toBe(1048576)
  })

  it('runs both scripts through sudo when asked', async () => {
    const { m, sh, serve } = setup()
    const l = m.launchers.create({ ...RING, sudo: true })
    await m.startLauncher(l.id)
    const start = sh.mock.calls.find((c) => c[2]?.input?.includes('setsid'))![2]!.input!
    expect(start).toContain("sudo -n true 2>/dev/null || { echo")
    expect(start).toContain(`sudo -n -H bash "./$2"`)
    serve(true)
    await m.refresh()
    await m.stopDeployment(l.id)
    await vi.waitFor(() => expect(m.launchers.list()[0].state).toBe('idle'))
    expect(sh.mock.calls.find((c) => c[2]?.input?.includes('kill -TERM'))![2]!.input).toContain("sudo -n -H timeout 900 bash ./'down-glm.sh'")
  })

  it('shares a node with Ollama, and the node shows the launcher', async () => {
    const { m, fetchMock } = setup()
    fetchMock.mockImplementation(async (url: string) => {
      if (url === 'http://10.0.0.14:11434/api/tags') return json({ models: [{ name: 'nomic-embed-text:latest' }] })
      throw new Error('ECONNREFUSED')
    })
    await m.refresh()
    const l = m.launchers.create({ ...RING, name: 'solo', nodeIds: ['spark-04'] })
    await m.startLauncher(l.id)
    expect(m.nodeDeployment('spark-04').deploymentId).toBe(l.id)
  })

  it("won't start on nodes another deployment holds, or edit while running", async () => {
    const { m } = setup()
    const a = m.launchers.create(RING)
    const b = m.launchers.create({ ...RING, name: 'other', nodeIds: ['spark-03', 'spark-04'] })
    await m.startLauncher(a.id)
    await expect(m.startLauncher(b.id)).rejects.toThrow(/spark-03 is serving/)
    expect(() => m.launchers.update(a.id, { ...RING, port: 9000 })).toThrow(/Stop GLM ring before changing/)
    // describing the model is fine while it runs
    expect(m.launchers.update(a.id, { ...RING, caps: ['tools', 'thinking'], maxOutput: 32768 })).toMatchObject({ caps: ['tools', 'thinking'], maxOutput: 32768, state: 'starting' })
    expect(() => m.launchers.remove(a.id)).toThrow(/Stop GLM ring/)
  })

  it('stops with the stop script, then frees the nodes', async () => {
    const { m, sh, serve } = setup()
    const l = m.launchers.create(RING)
    await m.startLauncher(l.id)
    serve(true)
    await m.refresh()
    await m.stopDeployment(l.id)
    await vi.waitFor(() => expect(m.launchers.list()[0].state).toBe('idle'))
    const stop = sh.mock.calls.find((c) => c[2]?.input?.includes('kill -TERM'))![2]!.input!
    expect(stop).toContain("timeout 900 bash ./'down-glm.sh'")
    expect(m.nodeDeployment('spark-02').deploymentId).toBeNull()
    await m.refresh()
    expect(m.list()).toHaveLength(0)
  })

  it('remembers when launchers of a project ran on a node, and not those of others', async () => {
    const { m, advance } = setup()
    const a = m.launchers.create({ ...RING, project: ' Atlas ' })
    const b = m.launchers.create({ ...RING, name: 'b', project: 'atlas', nodeIds: ['spark-02'] })
    const other = m.launchers.create({ ...RING, name: 'other', project: 'nova', nodeIds: ['spark-02'] })
    const alone = m.launchers.create({ ...RING, name: 'alone', nodeIds: ['spark-02'] })
    expect(a.project).toBe('Atlas')
    await m.startLauncher(a.id)
    advance(60_000)
    expect(m.launchers.ownRuns('spark-02', b.id)).toEqual([{ nodeIds: RING.nodeIds, from: 1_000_000, to: null }])
    await m.stopDeployment(a.id)
    await vi.waitFor(() => expect(m.launchers.list().find((l) => l.id === a.id)!.state).toBe('idle'))
    const run = { nodeIds: RING.nodeIds, from: 1_000_000, to: 1_060_000 }
    expect(m.launchers.ownRuns('spark-02', b.id)).toEqual([run])
    expect(m.launchers.ownRuns('spark-02', a.id)).toEqual([run])
    expect(m.launchers.ownRuns('spark-04', a.id)).toEqual([])
    expect(m.launchers.ownRuns('spark-02', other.id)).toEqual([])
    expect(m.launchers.ownRuns('spark-02', alone.id)).toEqual([])
    // its own runs count without a project, and moving it to another project takes them along
    m.launchers.update(a.id, { ...RING, project: '' })
    expect(m.launchers.ownRuns('spark-02', a.id)).toEqual([run])
    expect(m.launchers.ownRuns('spark-02', b.id)).toEqual([])
    // kept inside SparkMan, and forgotten after an hour
    expect(m.launchers.list()[0]).not.toHaveProperty('runs')
    advance(2 * 60 * 60_000)
    m.launchers.archive(a.id, true)
    expect(m.launchers.ownRuns('spark-02', a.id)).toEqual([])
  })

  it('fails when the start script exits non-zero, and goes down after missed probes', async () => {
    const { m, proc, serve } = setup()
    const l = m.launchers.create(RING)
    await m.startLauncher(l.id)
    Object.assign(proc, { alive: false, exit: '3' })
    await m.refresh()
    expect(m.launchers.list()[0]).toMatchObject({ state: 'failed', detail: 'up-glm.sh exited 3' })

    const k = m.launchers.create({ ...RING, name: 'k', nodeIds: ['spark-04'] })
    Object.assign(proc, { alive: true, pid: true, exit: '' })
    await m.launchers.stop(l.id)
    await vi.waitFor(() => expect(m.launchers.list().find((x) => x.id === l.id)!.state).toBe('idle'))
    await m.startLauncher(l.id)
    serve(true)
    await m.refresh()
    serve(false)
    for (let i = 0; i < 3; i++) await m.refresh()
    expect(m.launchers.list().find((x) => x.id === l.id)).toMatchObject({ state: 'down', detail: 'Not answering on :8888' })
    expect(k.state).toBe('idle')
  })

  it('says so when a Spark short of memory ended the model, also when its log comes late', async () => {
    const { m, host, proc, serve, advance } = setup()
    const why = 'spark-02 was almost out of memory'
    let known = false
    host.memoryStop = vi.fn(() => (known ? why : null))
    const l = m.launchers.create(RING)
    const now = () => m.launchers.list().find((x) => x.id === l.id)
    await m.startLauncher(l.id)
    serve(true)
    advance(60_000)
    await m.refresh()
    Object.assign(proc, { alive: false, exit: '' })
    serve(false)
    for (let i = 0; i < 3; i++) await m.refresh()
    expect(now()).toMatchObject({ state: 'down', detail: 'Stopped answering on :8888' })
    // asked for all its nodes, from about when it last answered
    expect(host.memoryStop).toHaveBeenLastCalledWith(RING.nodeIds, 1_030_000)
    known = true
    await m.refresh()
    await m.refresh()
    expect(now()).toMatchObject({ state: 'down', detail: why })
    expect(vi.mocked(host.activity).mock.calls.filter(([text]) => text.includes(why))).toEqual([[`Why GLM ring went down: ${why}`, 'spark-01']])

    // answering again clears it, and a start that ends that way says it too
    serve(true)
    await m.refresh()
    expect(now()).toMatchObject({ state: 'serving', detail: null })
    serve(false)
    await m.launchers.stop(l.id)
    await vi.waitFor(() => expect(now()!.state).toBe('idle'))
    await m.startLauncher(l.id)
    Object.assign(proc, { alive: false, exit: '137' })
    await m.refresh()
    expect(now()).toMatchObject({ state: 'failed', detail: why })
  })

  it('a failed start never turns serving because some other server answers on its port', async () => {
    const { m, proc, serve } = setup()
    const l = m.launchers.create(RING)
    await m.startLauncher(l.id)
    Object.assign(proc, { alive: false, exit: '1' })
    await m.refresh()
    expect(m.launchers.list()[0].state).toBe('failed')
    serve(true) // not this launcher's server: its script is gone
    await m.refresh()
    expect(m.launchers.list()[0]).toMatchObject({ state: 'failed', detail: 'up-glm.sh exited 1', models: [] })
  })

  it('editing a failed launcher onto other nodes leaves it idle, and a server already there is not adopted', async () => {
    const { m, proc, serve } = setup()
    const l = m.launchers.create({ ...RING, name: 'moved', nodeIds: ['spark-04'] })
    await m.startLauncher(l.id)
    Object.assign(proc, { alive: false, pid: false, exit: '1' })
    await m.refresh()
    expect(m.launchers.list()[0].state).toBe('failed')
    const { name, nodeIds, dir, startScript, stopScript, port, sudo, caps, maxOutput, notes } = { ...RING, name: 'moved' }
    m.launchers.update(l.id, { name, nodeIds, dir, startScript, stopScript, port, sudo, caps, maxOutput, notes })
    expect(m.launchers.list()[0]).toMatchObject({ state: 'idle', detail: null, models: [] })
    serve(true) // something else serves on the new head's port
    await m.refresh()
    expect(m.launchers.list()[0].state).toBe('idle')
  })

  it('a launcher cannot claim a head and port another launcher is serving from', async () => {
    const { m, proc, serve } = setup()
    const a = m.launchers.create({ ...RING, name: 'a', nodeIds: ['spark-01'] })
    await m.startLauncher(a.id)
    serve(true)
    await m.refresh()
    expect(m.launchers.list().find((x) => x.id === a.id)!.state).toBe('serving')
    // b shares a's head and port; a live process group on that head makes refresh look at b
    const b = m.launchers.create({ ...RING, name: 'b', nodeIds: ['spark-01'] })
    Object.assign(proc, { alive: true, pid: true, exit: '' })
    await m.refresh()
    expect(m.launchers.list().find((x) => x.id === b.id)).toMatchObject({ state: 'starting', models: [] })
    expect(m.launchers.list().find((x) => x.id === a.id)!.state).toBe('serving')
  })

  it('gives a script that exits 0 an hour to answer', async () => {
    const { m, proc, advance } = setup()
    const l = m.launchers.create(RING)
    await m.startLauncher(l.id)
    Object.assign(proc, { alive: false, exit: '0' })
    await m.refresh()
    expect(m.launchers.list()[0].state).toBe('starting')
    advance(LOAD_TIMEOUT_MS + 1)
    await m.refresh()
    expect(m.launchers.list()[0]).toMatchObject({ state: 'failed', detail: 'No answer on :8888 after 60 min' })
  })

  it('reads the log with colours and progress redraws cleaned up', async () => {
    const { m } = setup()
    const l = m.launchers.create(RING)
    expect(await m.launchers.log(l.id)).toBe('100%\nready\n')
    expect(cleanLog('a\r\rb')).toBe('b')
    expect(engineOf('vllm')).toBe('vLLM')
    expect(engineOf('someone')).toBe('Script')
  })
})

const KEY = 'Fam__hub__models--org--Name__snapshots__abc123'

/** setup() with a fake model deployer whose deploy resolves or rejects as the test says */
function withDeployer(result: () => Promise<unknown>) {
  const base = setup()
  const calls: { key: string; dir: string; nodes: string[]; repair?: boolean }[] = []
  const deployer = {
    library: {},
    deploy: async (r: { key: string; dir: string; nodes: { id: string }[]; repair?: boolean; onProgress?: (p: unknown) => void }) => {
      calls.push({ key: r.key, dir: r.dir, nodes: r.nodes.map((n) => n.id), repair: r.repair })
      r.onProgress?.({ key: r.key, phase: 'copying', host: r.nodes[0].id })
      return result()
    },
  } as unknown as ModelDeployer
  const m = new DeploymentManager({ nodes: () => base.nodes, groups: () => [], sh: base.sh, activity: vi.fn(), changed: vi.fn() }, new FleetDb(':memory:'), new GatewayDb(':memory:'), { deployer, fetch: base.fetchMock as unknown as typeof fetch })
  const settle = () => new Promise((r) => setTimeout(r, 0))
  return { ...base, m, calls, settle }
}

describe('launchers with a library model', () => {
  it('validates the model field: key shape and node folder, default folder by kind', () => {
    const known = (id: string) => id.startsWith('spark-')
    expect(validateLauncher(RING, known).model).toBeNull()
    expect(validateLauncher({ ...RING, model: { key: KEY, dir: '' } }, known).model).toEqual({ key: KEY, dir: '~/.cache/huggingface/hub/models--org--Name/snapshots/abc123' })
    expect(validateLauncher({ ...RING, model: { key: 'Fam__plain', dir: '/data/m/' } }, known).model).toEqual({ key: 'Fam__plain', dir: '/data/m' })
    expect(() => validateLauncher({ ...RING, model: { key: 'Fam__..__x', dir: '' } }, known)).toThrow(/not a library entry key/)
    expect(() => validateLauncher({ ...RING, model: { key: KEY, dir: '~/a b' } }, known)).toThrow(/Model folder/)
    expect(() => validateLauncher({ ...RING, model: { key: KEY, dir: '~/' } }, known)).toThrow(/Model folder/)
  })

  it('deploys to every node first, then starts with SPARKMAN_MODEL_DIR', async () => {
    const { m, sh, calls, settle } = withDeployer(async () => ({}))
    const l = m.launchers.create({ ...RING, model: { key: KEY, dir: '~/models/x' } })
    const started = await m.startLauncher(l.id)
    expect(started.state).toBe('deploying')
    await settle()
    expect(calls).toEqual([{ key: KEY, dir: '~/models/x', nodes: ['spark-01', 'spark-02', 'spark-03'], repair: false }])
    const start = sh.mock.calls.find((c) => c[2]?.input?.includes('setsid'))!
    expect(start[2]!.input).toContain(`export SPARKMAN_MODEL_DIR="$HOME"/'models/x' SPARKMAN_MODEL_KEY='${KEY}'`)
    expect(m.launchers.list()[0].state).toBe('starting')
  })

  it('a failed hash check stops the start and names the file (negative control)', async () => {
    const { m, sh, settle } = withDeployer(async () => { throw new Error('Hash check failed on spark-02: model-00003.safetensors does not match the library') })
    const l = m.launchers.create({ ...RING, model: { key: KEY, dir: '~/models/x' } })
    await m.startLauncher(l.id)
    await settle()
    const after = m.launchers.list()[0]
    expect(after.state).toBe('failed')
    expect(after.detail).toMatch(/spark-02: model-00003.safetensors/)
    expect(sh.mock.calls.some((c) => c[2]?.input?.includes('setsid'))).toBe(false)
  })

  it('holds the nodes while deploying: another launcher cannot start there, and stop cancels the copy', async () => {
    let release: () => void = () => {}
    const { m, settle } = withDeployer(() => new Promise((_, rej) => { release = () => rej(new Error('Deploy cancelled')) }))
    const a = m.launchers.create({ ...RING, model: { key: KEY, dir: '~/models/x' } })
    const b = m.launchers.create({ ...RING, name: 'other', nodeIds: ['spark-03'] })
    await m.startLauncher(a.id)
    await expect(m.startLauncher(b.id)).rejects.toThrow(/spark-03/)
    await m.launchers.stop(a.id)
    release()
    await settle()
    expect(m.launchers.list().find((x) => x.id === a.id)).toMatchObject({ state: 'idle', detail: 'Model copy cancelled' })
  })

  it('deploy without start repairs (repair: true) and leaves the launcher idle', async () => {
    const { m, sh, calls, settle } = withDeployer(async () => ({}))
    const l = m.launchers.create({ ...RING, model: { key: KEY, dir: '~/models/x' } })
    m.deployLauncherModel(l.id)
    await settle()
    expect(calls[0].repair).toBe(true)
    expect(m.launchers.list()[0].state).toBe('idle')
    expect(sh.mock.calls.some((c) => c[2]?.input?.includes('setsid'))).toBe(false)
    expect(() => m.deployLauncherModel(m.launchers.create({ ...RING, name: 'plain' }).id)).toThrow(/no library model/)
  })
})
