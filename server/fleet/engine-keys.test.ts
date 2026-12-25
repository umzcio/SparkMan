// @vitest-environment node
import { spawnSync, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LauncherInput } from '../../src/api/types.ts'
import { createGatewayApp } from '../gateway/proxy.ts'
import { GatewayDb } from '../gateway/store.ts'
import { Tier2Runner } from '../bench/tier2.ts'
import { FleetDb } from './db.ts'
import { DeploymentManager, type DeployHost } from './deployments.ts'
import { EngineKeys, secretsDir } from './engine-keys.ts'

const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } })
const KEYED: LauncherInput = { name: 'Big model 4x', nodeIds: ['spark-01', 'spark-02'], dir: '~/serve', startScript: 'serve.sh', stopScript: null, port: 8888, sudo: false, caps: ['tools'], maxOutput: null, notes: '', engineKey: true }
const PLAIN: LauncherInput = { ...KEYED, name: 'Small model', nodeIds: ['spark-03'], engineKey: false }

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'sm-engine-keys-'))
  dirs.push(d)
  return path.join(d, 'secrets')
}

/**
 * Two heads with fake engines: each answers /v1/models, /health and /metrics only with the right Bearer when it has a
 * key (like TensorFold with --api-key), and refuses everything else with 401.
 */
function setup() {
  const keys = new EngineKeys(tmp())
  let t = 1_000_000
  const alive = new Set<string>()
  /** the key each head's engine was started with (null: started without one) */
  const engineKey = new Map<string, string | null>()
  const nodes = ['spark-01', 'spark-02', 'spark-03'].map((id, i) => ({ id, ip: `10.0.0.1${i + 1}`, status: 'online', drained: false, memoryGB: 128, memUsedGB: 4 }))
  const ipOf = (id: string) => nodes.find((n) => n.id === id)!.ip
  const sh = vi.fn(async (id: string, command: string, opts?: { input?: string }) => {
    const script = opts?.input ?? command
    if (script.includes('setsid')) {
      alive.add(id)
      // what the head's engine reads from SPARKMAN_ENGINE_KEY_FILE: the heredoc's body
      const m = /<<'SPARKMAN_ENGINE_KEY'\n([0-9a-f]+)\nSPARKMAN_ENGINE_KEY/.exec(script)
      engineKey.set(ipOf(id), m ? m[1] : null)
      return { code: 0, stdout: 'started\n' }
    }
    if (script.includes('kill -0')) return { code: 0, stdout: `${alive.has(id) ? 1 : 0} ${alive.has(id) ? 'p' : '-'} \n` }
    return { code: 0, stdout: '' }
  })
  const activity = vi.fn()
  const host: DeployHost = { nodes: () => nodes, groups: () => [], sh, activity, changed: vi.fn() }
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url)
    if (!engineKey.has(u.hostname)) throw new Error('ECONNREFUSED')
    const want = engineKey.get(u.hostname)
    const got = new Headers(init?.headers).get('authorization')
    if (want && got !== `Bearer ${want}`) return new Response('{"error":"unauthorized"}', { status: 401 })
    if (u.pathname === '/v1/models') return json({ data: [{ id: u.hostname === '10.0.0.11' ? 'big-model' : 'small-model', owned_by: 'tensorfold' }] })
    if (u.pathname === '/health') return json({ context_length: 262144 })
    if (u.pathname === '/metrics') return new Response('tensorfold_generated_tokens_total 10\n')
    return new Response('', { status: 404 })
  })
  const gw = new GatewayDb(':memory:')
  const m = new DeploymentManager(host, new FleetDb(':memory:'), gw, { fetch: fetchMock as unknown as typeof fetch, now: () => t, keys })
  return { m, gw, keys, sh, activity, fetchMock, engineKey, advance: (ms: number) => (t += ms) }
}

const authOf = (call: unknown[]) => new Headers((call[1] as RequestInit | undefined)?.headers).get('authorization')

describe('engine keys', () => {
  it('keeps one 0600 key per launcher, cached until the file changes, and never names a file from a bad id', () => {
    const keys = new EngineKeys(tmp())
    expect(keys.read('ln-a')).toBeNull()
    const k = keys.ensure('ln-a')
    expect(k).toMatch(/^[0-9a-f]{64}$/)
    expect(keys.ensure('ln-a')).toBe(k)
    const file = keys.file('ln-a')!
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readFileSync(file, 'utf8').trim()).toBe(k)
    expect(keys.auth('ln-a')).toEqual({ authorization: `Bearer ${k}` })
    const k2 = keys.rotate('ln-a')
    expect(k2).not.toBe(k)
    expect(keys.read('ln-a')).toBe(k2)
    expect(keys.redact('ln-a', `--api-key ${k2} --port 1`)).toBe('--api-key <engine key> --port 1')
    keys.remove('ln-a')
    expect(keys.auth('ln-a')).toEqual({})
    expect(keys.file('../etc/passwd')).toBeNull()
    expect(keys.file('a/b')).toBeNull()
    expect(() => keys.rotate('../x')).toThrow()
  })

  it('defaults to a secrets folder beside the site config', () => {
    expect(secretsDir({ SPARKMAN_FLEET_CONFIG: '/srv/site/fleet.json' })).toBe('/srv/site/secrets')
    expect(secretsDir({ SPARKMAN_SECRETS_DIR: '/x/keys', SPARKMAN_FLEET_CONFIG: '/srv/site/fleet.json' })).toBe('/x/keys')
  })

  it('a keyed launcher: the key goes over SSH stdin, every poll and scrape sends it, and it reaches serving', async () => {
    const { m, gw, keys, sh, activity, fetchMock, engineKey } = setup()
    const l = m.launchers.create(KEYED)
    expect(m.launchers.list()[0]).toMatchObject({ engineKey: true, engineKeySet: false })
    await m.startLauncher(l.id)
    const key = keys.read(l.id)!
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    const start = sh.mock.calls.find((c) => c[2]?.input?.includes('setsid'))!
    // the command line is only `bash -s`; the key is in the script on stdin, written 0600 under a 0700 folder
    expect(start[1]).toBe('bash -s')
    expect(start[2]!.input).toContain('umask 077')
    expect(start[2]!.input).toContain(`export SPARKMAN_ENGINE_KEY_FILE="$HOME"/.cache/sparkman/keys/'${l.id}.key'`)
    expect(engineKey.get('10.0.0.11')).toBe(key)
    await m.refresh()
    expect(m.launchers.list()[0]).toMatchObject({ state: 'serving', models: ['big-model'], contextLength: 262144, engineKeySet: true })
    const toEngine = fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('http://10.0.0.11:8888/'))
    expect(toEngine.map((c) => new URL(String(c[0])).pathname)).toEqual(expect.arrayContaining(['/v1/models', '/health', '/metrics']))
    for (const c of toEngine) expect(authOf(c)).toBe(`Bearer ${key}`)
    // nowhere it could leak: the route table, the launcher JSON the API returns, the activity feed
    expect(Object.keys(gw.routes().models)).toEqual(['big-model'])
    expect(JSON.stringify(gw.routes())).not.toContain(key)
    expect(JSON.stringify(m.launchers.list())).not.toContain(key)
    expect(JSON.stringify(m.list())).not.toContain(key)
    expect(JSON.stringify(activity.mock.calls)).not.toContain(key)
  })

  it('writes the key where the start script reads it, and says what is in the way when it can’t', async () => {
    const { m, keys, sh } = setup()
    const l = m.launchers.create(KEYED)
    await m.startLauncher(l.id)
    const script = sh.mock.calls.find((c) => c[2]?.input?.includes('setsid'))![2]!.input!
    const key = keys.read(l.id)!
    const home = path.dirname(tmp())
    mkdirSync(path.join(home, 'serve'))
    writeFileSync(path.join(home, 'serve/serve.sh'), 'cp "$SPARKMAN_ENGINE_KEY_FILE" ./seen.part && mv ./seen.part ./seen\n')
    const run = () => spawnSync('bash', ['-s'], { input: script, env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' })
    const file = path.join(home, `.cache/sparkman/keys/${l.id}.key`)

    expect(run()).toMatchObject({ status: 0, stdout: 'started\n' })
    await vi.waitFor(() => expect(readFileSync(path.join(home, 'serve/seen'), 'utf8')).toBe(`${key}\n`))
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700)

    // what Docker leaves behind for a mounted file that wasn't there
    rmSync(file)
    mkdirSync(file)
    rmSync(path.join(home, 'serve/seen'))
    await vi.waitFor(() => expect(existsSync(path.join(home, `.cache/sparkman/launch/${l.id}.exit`))).toBe(true))
    const blocked = run()
    expect(blocked.status).toBe(3)
    expect(blocked.stdout).toContain(`${file} belongs to ${os.userInfo().username}. Docker makes such a folder`)
    expect(blocked.stdout + blocked.stderr).not.toContain(key)
    expect(existsSync(path.join(home, 'serve/seen'))).toBe(false)
  })

  it('negative control: a keyed engine whose key SparkMan lost refuses the polls (401), so the launcher never counts as serving', async () => {
    const { m, keys, fetchMock } = setup()
    const l = m.launchers.create(KEYED)
    await m.startLauncher(l.id)
    keys.remove(l.id)
    await m.refresh()
    expect(m.launchers.list()[0].state).toBe('starting')
    const polls = fetchMock.mock.calls.filter((c) => String(c[0]) === 'http://10.0.0.11:8888/v1/models')
    expect(polls.length).toBeGreaterThan(0)
    for (const c of polls) expect(authOf(c)).toBeNull()
    const answers = fetchMock.mock.calls.map((c, i) => [String(c[0]), fetchMock.mock.results[i].value] as const).filter(([u]) => u === 'http://10.0.0.11:8888/v1/models')
    for (const [, res] of answers) expect((await (res as Promise<Response>)).status).toBe(401)
  })

  it('an unkeyed launcher sends no Authorization header and its start script gets no key file', async () => {
    const { m, sh, fetchMock } = setup()
    const l = m.launchers.create(PLAIN)
    await m.startLauncher(l.id)
    const start = sh.mock.calls.find((c) => c[2]?.input?.includes('setsid'))!
    expect(start[2]!.input).not.toContain('SPARKMAN_ENGINE_KEY')
    await m.refresh()
    expect(m.launchers.list()[0]).toMatchObject({ state: 'serving', engineKey: false, engineKeySet: false })
    const toEngine = fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('http://10.0.0.13:8888/'))
    expect(toEngine.length).toBeGreaterThan(0)
    for (const c of toEngine) expect(authOf(c)).toBeNull()
  })

  it('a root launcher gets the key file through sudo too', async () => {
    const { m, sh } = setup()
    const l = m.launchers.create({ ...KEYED, sudo: true })
    await m.startLauncher(l.id)
    const start = sh.mock.calls.find((c) => c[2]?.input?.includes('setsid'))!
    expect(start[2]!.input).toContain(`sudo -n -H env SPARKMAN_ENGINE_KEY_FILE="$SPARKMAN_ENGINE_KEY_FILE" bash "./$2"`)
  })

  it('rotates only while stopped; turning the key off drops it here and on the head', async () => {
    const { m, keys, sh, activity } = setup()
    const l = m.launchers.create(KEYED)
    await m.startLauncher(l.id)
    expect(() => m.launchers.rotateKey(l.id)).toThrow(/Stop .* before rotating/)
    await m.launchers.stop(l.id)
    await vi.waitFor(() => expect(m.launchers.list()[0].state).toBe('idle'))
    const before = keys.read(l.id)!
    m.launchers.rotateKey(l.id)
    const after = keys.read(l.id)!
    expect(after).not.toBe(before)
    expect(JSON.stringify(activity.mock.calls)).not.toContain(after)
    m.launchers.update(l.id, { ...KEYED, engineKey: false })
    expect(keys.read(l.id)).toBeNull()
    expect(sh.mock.calls.some((c) => c[1].includes('rm -f') && c[1].includes(`${l.id}.key`))).toBe(true)
    expect(m.launchers.list()[0]).toMatchObject({ engineKey: false, engineKeySet: false })
    expect(() => m.launchers.rotateKey(l.id)).toThrow(/doesn't use an engine key/)
  })

  it('deleting a launcher deletes its key', async () => {
    const { m, keys } = setup()
    const l = m.launchers.create(KEYED)
    keys.ensure(l.id)
    m.launchers.remove(l.id)
    expect(keys.read(l.id)).toBeNull()
  })
})

describe('gateway with engine keys', () => {
  function gateway(keys: EngineKeys) {
    const db = new GatewayDb(':memory:')
    db.setRoutes({
      updatedAt: Date.now(),
      models: {
        big: [{ deploymentId: 'ln-keyed', engine: 'TensorFold', baseUrl: 'http://10.0.0.11:8888/v1', nodeIds: ['spark-01'], upstreamModel: 'big-model' }],
        small: [{ deploymentId: 'vllm-spark-03-small', engine: 'vLLM', baseUrl: 'http://10.0.0.13:8000/v1', nodeIds: ['spark-03'], upstreamModel: 'small-model' }],
      },
    })
    const { secret } = db.createKey('laptop', 60)
    const upstream = vi.fn(async (_url: string, init?: RequestInit) => {
      const want = keys.read('ln-keyed')
      const got = new Headers(init?.headers).get('authorization')
      if (String(_url).startsWith('http://10.0.0.11') && got !== `Bearer ${want}`) return new Response('{"error":"unauthorized"}', { status: 401 })
      return json({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
    })
    const app = createGatewayApp(db, { fetch: upstream as unknown as typeof fetch, engineAuth: (id) => keys.auth(id) })
    const post = (model: string) => app.request('/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ model, messages: [] }) })
    return { post, upstream, secret }
  }

  it('sends the launcher\'s key upstream instead of the client\'s, and nothing to an unkeyed server', async () => {
    const keys = new EngineKeys(tmp())
    const key = keys.ensure('ln-keyed')
    const { post, upstream, secret } = gateway(keys)
    expect((await post('big')).status).toBe(200)
    expect(authOf(upstream.mock.calls[0])).toBe(`Bearer ${key}`)
    expect((await post('small')).status).toBe(200)
    expect(authOf(upstream.mock.calls[1])).toBeNull()
    expect(JSON.stringify(upstream.mock.calls)).not.toContain(secret)
  })

  it('negative control: without the key file the keyed upstream refuses (401) and the client sees that refusal', async () => {
    const keys = new EngineKeys(tmp())
    keys.ensure('ln-keyed')
    keys.remove('ln-keyed')
    const { post, upstream } = gateway(keys)
    expect((await post('big')).status).toBe(401)
    expect(authOf(upstream.mock.calls[0])).toBeNull()
  })
})

describe('Tier 2 with an engine key', () => {
  it('hands the runners the key as SPARK_API_KEY, never as an argument, and keeps it out of failure reasons', async () => {
    const key = 'f'.repeat(64)
    const calls: { args: string[]; env: NodeJS.ProcessEnv }[] = []
    const spawn = (_cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => {
      calls.push({ args, env: opts.env })
      const child = new EventEmitter() as ChildProcess
      const out = new EventEmitter()
      Object.assign(child, { stdout: out, stderr: new EventEmitter(), kill: () => true })
      setTimeout(() => {
        out.emit('data', `env says SPARK_API_KEY=${key}\n`)
        child.emit('close', 1)
      }, 0)
      return child
    }
    const evalsDir = path.dirname(tmp())
    const runner = new Tier2Runner({ evalsDir, evalUser: 'evals', spawn })
    const progress: string[] = []
    const out = await runner.runAll({ label: 'x', model: 'm', note: '', tests: ['ifeval'], replicas: [{ name: 'spark-01', baseUrl: 'http://10.0.0.11:8888/v1', conc: 4, apiKey: key }], onProgress: (e) => progress.push(e.detail ?? '') })
    expect(out.failed).toHaveLength(1)
    expect(calls[0].env.SPARK_API_KEY).toBe(key)
    expect(calls[0].args.join(' ')).not.toContain(key)
    expect(JSON.stringify(out) + progress.join('\n')).not.toContain(key)
    expect(out.failed[0].reason).toContain('<engine key>')
  })
})
