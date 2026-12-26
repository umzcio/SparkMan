// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent, EventEnvelope, SessionSummary } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import type { RouteTable } from '../gateway/store.ts'
import { createFakeOmp, FAKE_MODELS } from './fake-omp.ts'
import { gatewayKey } from './host.ts'
import { OmpModels, toOption, writeConfig, type OmpModel } from './models.ts'
import { OmpClient, type OmpStart, type OmpTransport } from './rpc.ts'
import { OmpSession } from './session.ts'
import { questionsIn, readEditScript, toCard, todosIn } from './tools.ts'
import type { OmpFrame } from './types.ts'

let dir: string
const stores: SessionStore[] = []
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-omp-'))
})
afterEach(() => {
  for (const s of stores.splice(0)) s.closeAll()
  rmSync(dir, { recursive: true, force: true })
})

function setup(opts: { allowBypass?: boolean; models?: OmpModel[]; idleMs?: number } = {}) {
  const seen: OmpFrame[] = []
  const starts: OmpStart[] = []
  let models = opts.models ?? FAKE_MODELS
  const fake = createFakeOmp({ seen: (f) => seen.push(f) })
  const host = Object.assign(fake, { start: ((start) => (s: OmpStart) => (starts.push(s), start(s)))(fake.start), models: async () => models, prepare: async () => models })
  const store = new SessionStore({ dir, defaultCwd: '/srv', defaultMode: 'ask', allowBypass: opts.allowBypass, factory: (summary, events, hooks) => new OmpSession(summary, events, { ...hooks, host, allowBypass: opts.allowBypass, filesDir: path.join(dir, 'files'), idleMs: opts.idleMs }) })
  stores.push(store)
  return { store, seen, starts, serve: (m: OmpModel[]) => (models = m) }
}

type Kind = AgentEvent['kind']
type Ev<K extends Kind> = Extract<AgentEvent, { kind: K }>
function waitFor<K extends Kind>(s: { subscribe: (fn: (e: EventEnvelope) => void) => () => void }, kind: K, pred: (e: Ev<K>) => boolean = () => true) {
  const seen: string[] = []
  return new Promise<Ev<K>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${kind}; saw ${seen.join()}`)), 2000)
    const off = s.subscribe(({ event }) => {
      seen.push(event.kind)
      if (event.kind !== kind || !pred(event as Ev<K>)) return
      clearTimeout(timer)
      off()
      resolve(event as Ev<K>)
    })
  })
}
const idle = (s: Parameters<typeof waitFor>[0]) => waitFor(s, 'status', (e) => e.state === 'idle')
const said = (s: { allEvents: () => EventEnvelope[] }) => s.allEvents().map((e) => e.event)

describe('OmpSession', () => {
  it('asks before a command, runs it, and says how many tokens it took', async () => {
    const { store, starts } = setup()
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('How full is the disk?')
    const ask = await asked
    expect(ask).toMatchObject({ toolName: 'Bash', input: { command: 'df -h /', description: 'Check disk usage' }, always: { rules: ['Bash'], lasts: 'session' } })
    expect(s.activity.asks).toBe(true)
    const done = idle(s)
    s.decide(ask.requestId, { behavior: 'allow' })
    await done
    const events = said(s)
    expect(events.map((e) => e.kind).filter((k) => k !== 'text_delta')).toEqual(['user', 'status', 'session', 'thinking', 'tool_use', 'permission_request', 'permission_resolved', 'tool_result', 'assistant_text', 'context', 'turn_end', 'status'])
    expect(events.find((e) => e.kind === 'assistant_text')).toMatchObject({ text: expect.stringContaining('42% full') as string })
    expect(events.find((e) => e.kind === 'turn_end')).toMatchObject({ costUsd: 0, tokens: 3720, isError: false })
    expect(s.summary.model).toBe('sparkman/gpt-oss-120b')
    expect(starts).toEqual([{ cwd: '/srv', model: 'sparkman/gpt-oss-120b' }])
    expect(await s.context()).toMatchObject({ totalTokens: 1240, maxTokens: 131072 })
  })

  it('a tool that was allowed for the session isn’t asked about again, but a protected folder always is', async () => {
    const { store } = setup({ allowBypass: true })
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('check')
    const ask = await asked
    let done = idle(s)
    s.decide(ask.requestId, { behavior: 'allow', always: true })
    await done
    done = idle(s)
    s.send('check again')
    await done
    expect(said(s).filter((e) => e.kind === 'permission_request')).toHaveLength(1)

    await s.setMode('never-ask')
    const guarded = waitFor(s, 'permission_request')
    s.send('read the secret')
    const guard = await guarded
    expect(guard).toMatchObject({ toolName: 'Read', reason: 'Restricted folder: /etc/keys' })
    expect(guard.always).toBeUndefined()
    done = idle(s)
    s.decide(guard.requestId, { behavior: 'deny' })
    await done
    expect(said(s).findLast((e) => e.kind === 'assistant_text')).toMatchObject({ text: 'Then I leave it alone.' })
  })

  it('"Accept edits" lets an edit through, shown as a diff, and still asks about commands', async () => {
    const { store } = setup()
    const s = store.create({ mode: 'edits' })
    const done = idle(s)
    s.send('edit the notes')
    await done
    expect(said(s).some((e) => e.kind === 'permission_request')).toBe(false)
    expect(said(s).find((e) => e.kind === 'tool_use')).toMatchObject({ name: 'ApplyPatch', input: { changes: [{ path: '/srv/notes.md', diff: '-replicas: 2\n+replicas: 3' }] } })
    const asked = waitFor(s, 'permission_request')
    s.send('check')
    expect((await asked).toolName).toBe('Bash')
  })

  it('without the host’s consent "Never ask" can’t be chosen, and a session saved in it asks', async () => {
    const { store } = setup()
    const s = store.create({ mode: 'never-ask' })
    expect(s.summary.mode).toBe('ask')
    await expect(s.setMode('never-ask')).rejects.toThrow('disabled')
  })

  it('asks its questions with the card the other agents use', async () => {
    const { store } = setup()
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('ask me')
    const ask = await asked
    expect(ask).toMatchObject({ toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which disk should I check?' }] } })
    const done = idle(s)
    s.decide(ask.requestId, { behavior: 'allow', updatedInput: { answers: { 'Which disk should I check?': 'Data' } } })
    await done
    expect(said(s).findLast((e) => e.kind === 'assistant_text')).toMatchObject({ text: 'You picked Data.' })
  })

  it('a message written while it works waits, can be taken back, and is read after the step', async () => {
    const { store, seen } = setup()
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('check')
    const ask = await asked
    s.send('never mind')
    await expect(s.takeBack!()).resolves.toEqual({ text: 'never mind', files: [] })
    s.send('plan it')
    expect(seen.filter((f) => f.type === 'steer').map((f) => f.message)).toEqual(['never mind', 'plan it'])
    const done = idle(s)
    s.decide(ask.requestId, { behavior: 'allow' })
    await done
    const events = said(s)
    expect(events.filter((e) => e.kind === 'user').map((e) => e.text)).toEqual(['check', 'plan it'])
    expect(events.filter((e) => e.kind === 'turn_end')).toHaveLength(1)
    expect(events.findLast((e) => e.kind === 'tool_use')).toMatchObject({ name: 'TodoWrite', input: { todos: [{ content: 'Check disk usage', status: 'completed' }, { content: 'Report findings', status: 'in_progress' }] } })
  })

  it('Stop ends the turn, answers what was asked and drops what waited', async () => {
    const { store } = setup()
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('check')
    await asked
    s.send('and then this')
    const done = idle(s)
    await s.interrupt()
    await done
    const events = said(s)
    expect(events.findLast((e) => e.kind === 'turn_end')).toMatchObject({ stopped: true, isError: false })
    expect(events.filter((e) => e.kind === 'permission_resolved')).toMatchObject([{ behavior: 'deny' }])
    expect(events.some((e) => e.kind === 'notice' && e.text === 'Dropped 1 waiting message.')).toBe(true)
    // and it goes on
    const again = waitFor(s, 'permission_request')
    s.send('check')
    await again
  })

  it('Stop while it is still starting leaves nothing behind', async () => {
    const { store, seen } = setup()
    const s = store.create()
    s.send('check')
    await s.interrupt()
    expect(s.summary.state).toBe('idle')
    await new Promise((r) => setTimeout(r, 30))
    expect(seen.some((f) => f.type === 'prompt')).toBe(false)
    expect(s.summary.state).toBe('idle')
  })

  it('says what went wrong: a server that is gone, a process that ends, a model nobody serves', async () => {
    const { store, serve, starts } = setup()
    const s = store.create()
    let done = idle(s)
    s.send('offline')
    await done
    expect(said(s).find((e) => e.kind === 'notice')).toMatchObject({ source: 'api', text: expect.stringMatching(/: retrying \(attempt 1 of 3\)$/) as string })
    expect(said(s).find((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('Couldn\'t connect') as string })
    expect(said(s).findLast((e) => e.kind === 'turn_end')).toMatchObject({ isError: true })
    done = idle(s)
    s.send('crash')
    await done
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: 'omp stopped: out of memory' })
    serve(FAKE_MODELS.slice(1))
    done = idle(s)
    s.send('check')
    await done
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: 'gpt-oss-120b isn’t being served right now. Pick another model, or start it again.' })
    expect(starts).toHaveLength(1)
  })

  it('another model or effort counts from the next message on, in a new process', async () => {
    const { store, starts } = setup()
    const s = store.create({ mode: 'edits', model: 'sparkman/gpt-oss-120b', options: { effort: 'max' } })
    let done = idle(s)
    s.send('edit')
    await done
    await expect(s.setModel('sparkman/nope')).rejects.toThrow('isn’t being served')
    await s.setModel('ollama/gemma3:27b')
    done = idle(s)
    s.send('edit')
    await done
    expect(starts).toEqual([{ cwd: '/srv', model: 'sparkman/gpt-oss-120b', effort: 'high' }, { cwd: '/srv', model: 'ollama/gemma3:27b' }])
  })

  it('goes on by itself when a helper is done, and then ends the process when nothing happens', async () => {
    const { store } = setup({ idleMs: 30 })
    const s = store.create({ mode: 'edits' })
    const asked = waitFor(s, 'permission_request')
    s.send('helper')
    const ask = await asked
    const woken = waitFor(s, 'assistant_text', (e) => e.text.startsWith('Reader says'))
    s.decide(ask.requestId, { behavior: 'allow' })
    // nobody may end it meanwhile
    await s.setEffort('low')
    await woken
    await idle(s)
    expect(said(s).flatMap((e) => (e.kind === 'task' ? [`${e.description} ${e.status}`] : []))).toEqual(['Reader running', 'Reader completed'])
    expect(said(s).filter((e) => e.kind === 'turn_end')).toHaveLength(2)
    expect(s.activity.since).toBeNull()
    // one that has nothing to do doesn't stay either
    const t = store.create({ mode: 'edits' })
    const done = idle(t)
    t.send('edit')
    await done
    expect(t.activity.since).not.toBeNull()
    await new Promise((r) => setTimeout(r, 80))
    expect(t.activity.since).toBeNull()
  })

  it('runs the commands that make sense here, and none of the others', async () => {
    const { store, seen } = setup()
    const s = store.create()
    let done = idle(s)
    s.send('/context')
    await done
    done = idle(s)
    s.send('/share')
    await done
    expect(said(s).filter((e) => e.kind === 'command_output').map((e) => e.text)).toEqual(['Context window: 131072 tokens (1% used)', '/share isn’t available here.'])
    expect(seen.filter((f) => f.type === 'prompt')).toHaveLength(1)
    expect(said(s).some((e) => e.kind === 'turn_end')).toBe(false)
    expect((await s.capabilities()).commands.map((c) => c.name)).toEqual(['compact', 'context', 'init'])
  })

  it('pictures go to a model that sees them, and another one says so', async () => {
    const { store, seen } = setup()
    const picture = { mediaType: 'image/png' as const, data: 'aGk=' }
    const s = store.create({ mode: 'edits', model: 'sparkman/qwen3-vl-32b' })
    let done = idle(s)
    s.send('edit like this', [picture])
    await done
    expect(seen.find((f) => f.type === 'prompt')).toMatchObject({ images: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }] })
    // more than omp takes in one line: it opens the saved one
    done = idle(s)
    s.send('edit like this', [{ ...picture, data: 'a'.repeat(1_000_000) }], { pictures: ['picture.png'], files: [] })
    await done
    const large = seen.findLast((f) => f.type === 'prompt')
    expect(large?.images).toBeUndefined()
    expect(large?.message).toContain(`- ${path.join(dir, 'files', 'picture.png')}`)
    const blind = store.create({ model: 'sparkman/gpt-oss-120b' })
    done = idle(blind)
    blind.send('look', [picture])
    await done
    expect(said(blind).find((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('can’t look at pictures') as string })
  })

  it('is served under /api/omp, with the models that are there', async () => {
    const { store } = setup()
    const app = createApp({ store, omp: { store, models: async () => FAKE_MODELS.map(toOption) }, allowedUsers: [], defaultCwd: dir, fake: true, isLoopback: () => true })
    const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect(((await (await app.request('/api/omp/models')).json()) as { displayName: string }[]).map((m) => m.displayName).slice(0, 3)).toEqual(['gpt-oss-120b', 'Qwen3-VL-32B', 'gemma3:27b'])
    expect((await app.request('/api/omp/sessions', json({ model: 'sparkman/nope' }))).status).toBe(400)
    expect((await app.request('/api/omp/sessions', json({ mode: 'never-ask' }))).status).toBe(400)
    const s = (await (await app.request('/api/omp/sessions', json({ mode: 'edits', model: 'ollama/gemma3:27b' }))).json()) as SessionSummary
    expect(s).toMatchObject({ mode: 'edits', model: 'ollama/gemma3:27b' })
    expect((await app.request(`/api/omp/sessions/${s.id}/mcp`)).status).toBe(501)
    expect((await app.request(`/api/omp/sessions/${s.id}/model`, json({ model: 'sparkman/gpt-oss-120b' }))).status).toBe(200)
    expect((await app.request(`/api/omp/sessions/${s.id}/model`, json({ model: 'sparkman/nope' }))).status).toBe(409)
    expect((await app.request('/api/claude/models')).status).toBe(404)
  })
})

describe('omp’s models and settings', () => {
  const target = { launcherId: 'l', node: 'n', url: 'http://n:8000' }
  const table = {
    models: {
      'coder-large': [{ ...target, contextLength: 262144, maxOutput: 65536, caps: ['tools', 'thinking'], label: 'Coder Large (TP2, spark-1+spark-2)' }],
      'no-tools': [{ ...target, caps: ['thinking'] }],
      'text-embed': [{ ...target, embedding: true }],
      unknown: [target],
      gone: [],
    },
  } as unknown as RouteTable

  it('lists what the gateway serves and an Ollama server has, without what an agent can’t use', async () => {
    const asked: string[] = []
    const ollama = (async (url: string, init?: { body?: string }) => {
      asked.push(url)
      if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: 'gemma3:27b', digest: 'a' }, { name: 'embedder:latest', digest: 'b' }] })
      return Response.json(String(init?.body).includes('gemma') ? { capabilities: ['completion', 'tools', 'vision'], serving_context_length: 32768, model_info: { 'gemma3.context_length': 131072 } } : { capabilities: ['embedding'] })
    }) as unknown as typeof fetch
    let now = 0
    const models = new OmpModels({ gateway: { routes: () => table, url: '', key: () => '' }, ollama: 'http://ollama:11434/', fetch: ollama, now: () => now })
    const list = await models.list()
    expect(list.map((m) => [m.ref, m.context, m.images, m.thinking])).toEqual([['sparkman/coder-large', 262144, false, true], ['sparkman/unknown', 131072, false, false], ['ollama/gemma3:27b', 32768, true, false]])
    // by name and by what a program asks for; where they run is left out
    expect(list.map(toOption).map((o) => [o.from, o.displayName, o.id, o.description, o.defaultEffort])).toEqual([['sparkman', 'Coder Large', 'coder-large', '256K context', 'high'], ['sparkman', 'unknown', undefined, '128K context', undefined], ['ollama', 'gemma3:27b', undefined, '32K context · sees pictures', undefined]])
    await models.list()
    expect(asked).toHaveLength(3)
    now = 61_000
    await models.list()
    // what a model can do is only asked once
    expect(asked).toHaveLength(4)
  })

  it('an Ollama server that is off only takes its own models away', async () => {
    const off = (async () => Promise.reject(new Error('refused'))) as unknown as typeof fetch
    expect((await new OmpModels({ gateway: { routes: () => table, url: '', key: () => '' }, ollama: 'http://ollama:11434', fetch: off }).list()).map((m) => m.provider)).toEqual(['sparkman', 'sparkman'])
  })

  it('writes omp’s settings where only the owner reads them: the models, and no way out', () => {
    const sources = { gateway: { routes: () => table, url: 'http://127.0.0.1:4200/v1', key: () => 'sk-example' }, ollama: null }
    writeConfig(dir, sources, FAKE_MODELS, { restricted: ['/home/u/.ssh'], tools: ['ask_user'] })
    const read = (f: string) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as Record<string, Record<string, unknown>>
    expect(Object.keys(read('models.yml').providers)).toEqual(['sparkman'])
    expect(readFileSync(path.join(dir, 'models.yml'), 'utf8')).not.toContain('sk-example')
    expect(read('config.yml')).toMatchObject({ enabledModels: ['sparkman/*', 'ollama/*'], defaultThinkingLevel: 'high', tools: { approvalMode: 'always-ask', approval: { ask_user: 'allow' }, restrictedFolders: ['/home/u/.ssh'] }, web_search: { enabled: false } })
    expect(statSync(path.join(dir, 'gateway.key')).mode & 0o777).toBe(0o600)
  })

  it('has a gateway key of its own, made again when it was revoked', () => {
    const keys: { id: string; revokedAt: number | null }[] = []
    const db = { listKeys: () => keys, createKey: (name: string) => (keys.push({ id: String(keys.length), revokedAt: null }), { key: { id: String(keys.length - 1) }, secret: `${name} ${keys.length}` }) }
    const key = gatewayKey(db as unknown as Parameters<typeof gatewayKey>[0], path.join(dir, 'k.json'))
    expect([key(), key()]).toEqual(['omp in SparkMan 1', 'omp in SparkMan 1'])
    keys[0].revokedAt = 1
    expect(key()).toBe('omp in SparkMan 2')
  })
})

describe('what omp says', () => {
  it('a long line that came in pieces is put together again', () => {
    const got: OmpFrame[] = []
    let feed!: (f: OmpFrame) => void
    const transport: OmpTransport = { send: () => undefined, onFrame: (fn) => (feed = fn), onEnd: () => undefined, close: () => undefined }
    new OmpClient(transport, { frame: (f) => got.push(f), end: () => undefined })
    const whole = Buffer.from(JSON.stringify({ type: 'notice', message: 'größer' }))
    const cut = whole.indexOf(0xc3) + 1 // in the middle of a character
    feed({ type: 'rpc_chunk', chunkId: 'a', index: 0, count: 2, data: whole.subarray(0, cut).toString('base64') })
    expect(got).toEqual([])
    feed({ type: 'rpc_chunk', chunkId: 'a', index: 1, count: 2, data: whole.subarray(cut).toString('base64') })
    expect(got).toEqual([{ type: 'notice', message: 'größer' }])
  })

  it('reads the script of an edit', () => {
    expect(readEditScript('@@:open a.ts\n@@:find\nold\n@@:rep\nnew\n\n@@:find\nanchor\n@@:after\n\\@@:open x\n@@:open b.ts\n@@:find\ngone\n@@:rep\n')).toEqual([
      { path: 'a.ts', diff: '-old\n+new\n ⋯\n anchor\n+@@:open x' },
      { path: 'b.ts', diff: '-gone' },
    ])
    expect(readEditScript('something else')).toBeNull()
  })

  it('shows its tools as the cards know them', () => {
    expect(toCard('read', { path: 'src/a.ts:10-40', i: 'x' }, '/srv')).toEqual({ name: 'Read', input: { file_path: '/srv/src/a.ts', lines: '10-40' } })
    expect(toCard('read', { path: 'https://example.com/a' }, '/srv')).toEqual({ name: 'WebFetch', input: { url: 'https://example.com/a' } })
    expect(toCard('read', { path: 'agent://Reader' }, '/srv')).toEqual({ name: 'Read', input: { file_path: 'agent://Reader' } })
    expect(toCard('edit', { path: 'a', edits: [{ old_text: '1', new_text: '2' }] }, '/srv')).toEqual({ name: 'MultiEdit', input: { file_path: '/srv/a', edits: [{ old_string: '1', new_string: '2' }] } })
    expect(toCard('browser', { action: 'open', i: 'Look' }, '/srv')).toEqual({ name: 'Browser', input: { action: 'open', description: 'Look' } })
  })

  it('takes questions that don’t quite keep to the form', () => {
    expect(questionsIn({ questions: '[{"question":"A?","options":["x","x",{"label":"y"}]}]' })).toEqual([{ question: 'A?', multiSelect: false, options: [{ label: 'x' }, { label: 'y' }] }])
    expect(questionsIn({ question: 'B?' })).toEqual([{ question: 'B?', multiSelect: false, options: [] }])
    expect(questionsIn({ questions: 3 })).toEqual([])
  })

  it('a to-do list without anything left in it is none', () => {
    expect(todosIn({ phases: [{ name: 'x', tasks: [{ content: 'a', status: 'abandoned' }] }] })).toBeNull()
  })
})
