// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, EventEnvelope, SessionSummary } from '../../src/host-sessions/protocol.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { createApp } from '../app.ts'
import { createFakeAppServer, createFakeCodexTmux } from './fake-app-server.ts'
import { CodexHost } from './host.ts'
import { RpcClient, type CodexTransport, type RpcMessage } from './rpc.ts'
import { CodexSession } from './session.ts'
import { reopenIn } from '../host-sessions/restarts.ts'
import { CodexWindows, readCodexDraft } from './windows.ts'

let dir: string
const cleanup: (() => void)[] = []
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-codex-'))
})
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
  rmSync(dir, { recursive: true, force: true })
})

/** A Codex store on the fake app-server; `sent` records every client → server message. */
function setup(opts: { allowBypass?: boolean; delayMs?: number } = {}) {
  const sent: RpcMessage[] = []
  const fake = createFakeAppServer({ delayMs: opts.delayMs })
  const host = new CodexHost((): CodexTransport => {
    const t = fake()
    return { ...t, send: (m) => (sent.push(m), t.send(m)) }
  })
  const make = () =>
    new SessionStore({
      dir,
      defaultCwd: '/srv',
      defaultMode: 'auto',
      allowBypass: opts.allowBypass,
      factory: (summary, events, hooks) => new CodexSession(summary, events, { ...hooks, host, allowBypass: opts.allowBypass }),
    })
  const store = make()
  cleanup.push(() => {
    store.closeAll()
    host.close()
  })
  return { store, host, sent, make }
}

type Kind = AgentEvent['kind']
type Ev<K extends Kind> = Extract<AgentEvent, { kind: K }>
function waitFor<K extends Kind>(s: { subscribe: (fn: (e: EventEnvelope) => void) => () => void }, kind: K, pred: (e: Ev<K>) => boolean = () => true) {
  const seen: AgentEvent[] = []
  return new Promise<{ event: Ev<K>; seen: AgentEvent[] }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${kind}; saw ${seen.map((e) => e.kind).join(',')}`)), 2000)
    const off = s.subscribe((env) => {
      seen.push(env.event)
      if (env.event.kind === kind && pred(env.event as Ev<K>)) {
        clearTimeout(timer)
        off()
        resolve({ event: env.event as Ev<K>, seen })
      }
    })
  })
}
const idle = (s: Parameters<typeof waitFor>[0]) => waitFor(s, 'status', (e) => e.state === 'idle')

describe('CodexSession', () => {
  it('runs a turn in auto mode without asking: streams, runs the command, reports tokens', async () => {
    const { store, sent } = setup()
    const s = store.create()
    expect(s.summary.mode).toBe('auto')
    const done = idle(s)
    s.send('How full is the disk?')
    const kinds = (await done).seen.map((e) => e.kind)
    expect(kinds).toContain('session')
    expect(kinds).toContain('thinking')
    expect(kinds).not.toContain('permission_request')
    const events = s.allEvents().map((e) => e.event)
    expect(events.find((e) => e.kind === 'tool_use')).toMatchObject({ name: 'Shell', input: { command: 'df -h /' } })
    expect(events.find((e) => e.kind === 'tool_result')).toMatchObject({ isError: false })
    expect(events.find((e) => e.kind === 'turn_end')).toMatchObject({ costUsd: 0, tokens: 2400, isError: false })
    expect(s.summary.threadId).toMatch(/^thr_fake/)
    const turnStart = sent.find((m) => m.method === 'turn/start')!.params as Record<string, unknown>
    expect(turnStart).toMatchObject({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite' }, summary: 'auto' })
  })

  it('asks before commands in "Ask every time" mode and reports a decline', async () => {
    const { store } = setup()
    const s = store.create({ mode: 'untrusted' })
    const req = waitFor(s, 'permission_request')
    s.send('check the disk')
    const { event } = await req
    expect(event).toMatchObject({ toolName: 'Shell', input: { command: 'df -h /' } })
    const done = waitFor(s, 'assistant_text', (e) => e.text.startsWith('Okay'))
    s.decide(event.requestId, { behavior: 'deny' })
    await done
    expect(s.allEvents().map((e) => e.event).find((e) => e.kind === 'tool_result')).toMatchObject({ isError: true })
  })

  it('answers request_user_input questions through the question card', async () => {
    const { store } = setup()
    const s = store.create()
    const req = waitFor(s, 'permission_request')
    s.send('ask me which disk')
    const { event } = await req
    expect(event.toolName).toBe('AskUserQuestion')
    const done = waitFor(s, 'assistant_text', (e) => e.text.startsWith('You picked'))
    s.decide(event.requestId, { behavior: 'allow', updatedInput: { ...event.input, answers: { 'Which disk should I check?': 'Data' } } })
    expect((await done).event.text).toBe('You picked Data.')
  })

  it('shows file changes for approval and updates the plan card in place', async () => {
    const { store } = setup()
    const s = store.create({ mode: 'read-only' })
    const req = waitFor(s, 'permission_request')
    s.send('edit the config')
    const { event } = await req
    expect(event.toolName).toBe('ApplyPatch')
    expect((event.input.changes as { diff: string }[])[0].diff).toContain('+replicas: 3')
    const done = idle(s)
    s.decide(event.requestId, { behavior: 'allow', forSession: true })
    await done

    const planDone = idle(s)
    s.send('make a plan')
    await planDone
    const plans = s.allEvents().map((e) => e.event).filter((e): e is Ev<'tool_use'> => e.kind === 'tool_use' && e.name === 'TodoWrite')
    expect(plans).toHaveLength(2)
    expect(new Set(plans.map((p) => p.toolUseId)).size).toBe(1)
  })

  it('applies mode, model and thinking on the next turn, and never offers full access without opt-in', async () => {
    const { store, sent } = setup()
    const s = store.create({ mode: 'full-access' })
    expect(s.summary.mode).toBe('auto')
    await expect(s.setMode('full-access')).rejects.toThrow(/disabled/)
    await expect(s.setMode('bypassPermissions')).rejects.toThrow(/Unknown/)
    await s.setMode('read-only')
    await s.setModel('gpt-6.1-mini')
    await s.setShowThinking(false)
    const req = waitFor(s, 'permission_request')
    s.send('check the disk')
    await req
    const turnStart = sent.filter((m) => m.method === 'turn/start').at(-1)!.params as Record<string, unknown>
    expect(turnStart).toMatchObject({ model: 'gpt-6.1-mini', summary: 'none', approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } })
  })

  it('queues messages sent mid-turn and drops the queue on interrupt', async () => {
    const { store, sent } = setup()
    const s = store.create({ mode: 'untrusted' })
    const req = waitFor(s, 'permission_request')
    s.send('check the disk')
    s.send('and again')
    await req
    const done = idle(s)
    await s.interrupt()
    const { seen } = await done
    expect(seen.some((e) => e.kind === 'notice' && e.text.includes('Dropped 1 queued'))).toBe(true)
    expect(sent.filter((m) => m.method === 'turn/start')).toHaveLength(1)
    expect(sent.some((m) => m.method === 'turn/interrupt')).toBe(true)
  })

  it('/compact makes room, once there is something to summarize', async () => {
    const { store, sent } = setup()
    const s = store.create()
    s.send('/compact')
    expect(s.eventsAfter(0).at(-1)!.event).toMatchObject({ kind: 'notice', text: 'There is nothing to summarize yet.' })
    expect(s.summary).toMatchObject({ title: 'New session', state: 'idle' })
    const first = idle(s)
    s.send('check the disk')
    await first
    const done = idle(s)
    s.send('/compact')
    const { seen } = await done
    expect(seen.filter((e) => e.kind === 'compacting').map((e) => e.on)).toEqual([true, false])
    expect(seen.filter((e) => e.kind === 'notice' && e.source === 'compact')).toHaveLength(1)
    expect(sent.filter((m) => m.method === 'turn/start')).toHaveLength(1)
  })

  it('/review reviews what isn’t committed, or what is named, in the mode chosen last, and can be stopped', async () => {
    const { store, sent } = setup({ delayMs: 5 })
    const s = store.create()
    await s.setMode('read-only')
    const done = idle(s)
    s.send('/review')
    s.send('/review only the tests')
    const { seen } = await done
    expect(sent.filter((m) => m.method === 'review/start').map((m) => (m.params as { target: unknown }).target)).toEqual([{ type: 'uncommittedChanges' }, { type: 'custom', instructions: 'only the tests' }])
    expect(sent.find((m) => m.method === 'thread/settings/update')?.params).toMatchObject({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } })
    // the message Codex begins a review with isn't the user's
    expect(s.eventsAfter(0).flatMap(({ event: e }) => (e.kind === 'user' ? [e.text] : []))).toEqual(['/review', '/review only the tests'])
    expect(seen.filter((e) => e.kind === 'assistant_text' && e.text.includes('[P1]'))).toHaveLength(2)

    const stopped = idle(s)
    const at = waitFor(s, 'tool_use')
    s.send('/review')
    await at
    await s.interrupt()
    expect((await stopped).seen.find((e) => e.kind === 'turn_end')).toMatchObject({ stopped: true })
  })

  it('/goal works on until it is reached, and says so once', async () => {
    const { store, sent } = setup()
    const s = store.create()
    s.send('/goal')
    await waitFor(s, 'notice', (e) => e.text.startsWith('No goal is set'))
    const done = waitFor(s, 'notice', (e) => e.text === 'The goal is reached.')
    s.send('/goal All tests pass')
    const { seen } = await done
    expect(s.summary.title).toBe('All tests pass')
    expect(seen.filter((e) => e.kind === 'notice').map((e) => e.text)).toEqual([expect.stringContaining('“All tests pass”'), 'The goal is reached.'])
    expect(seen.filter((e) => e.kind === 'assistant_text')).toHaveLength(2)
    expect(sent.some((m) => m.method === 'turn/start')).toBe(false)
    await vi.waitFor(() => expect(s.summary.state).toBe('idle'))
    const shown = waitFor(s, 'notice')
    s.send('/goal')
    expect((await shown).event.text).toBe('Goal: “All tests pass”, reached (2 min, 4,800 tokens so far).')
    const dropped = waitFor(s, 'notice')
    s.send('/goal clear')
    expect((await dropped).event.text).toBe('The goal is dropped.')
  })

  it('Stop holds the goal, too, until /goal resume', async () => {
    const { store } = setup({ delayMs: 5 })
    const s = store.create()
    const at = waitFor(s, 'text_delta')
    s.send('/goal All tests pass')
    await at
    const held = waitFor(s, 'notice', (e) => e.text.startsWith('The goal is paused'))
    await s.interrupt()
    await held
    const done = waitFor(s, 'notice', (e) => e.text === 'The goal is reached.')
    s.send('/goal resume')
    expect((await done).seen.some((e) => e.kind === 'notice' && e.text === 'Codex goes on with the goal.')).toBe(true)
  })

  it('hands a skill on as one, and any other text that starts with a slash as it is', async () => {
    const { store, sent } = setup()
    const s = store.create()
    const done = idle(s)
    s.send('/deploy-check node 2')
    s.send('/etc/hosts has what in it?')
    await done
    expect(sent.filter((m) => m.method === 'turn/start').map((m) => (m.params as { input: unknown[] }).input)).toEqual([
      [{ type: 'skill', name: 'deploy-check', path: '/home/codex/.codex/skills/deploy-check/SKILL.md' }, { type: 'text', text: '$deploy-check node 2', text_elements: [] }],
      [{ type: 'text', text: '/etc/hosts has what in it?', text_elements: [] }],
    ])
    expect(s.eventsAfter(0).find((e) => e.event.kind === 'user')?.event).toMatchObject({ text: '/deploy-check node 2' })
  })

  it('resumes its thread after a SparkMan restart', async () => {
    const { store, make, sent, host } = setup()
    const s = store.create()
    const done = idle(s)
    s.send('check the disk')
    await done
    const threadId = s.summary.threadId
    store.closeAll()
    host.close() // the app-server goes too
    const again = make().get(s.id)!
    expect(again.summary.threadId).toBe(threadId)
    const done2 = idle(again)
    again.send('check again')
    await done2
    expect(sent.find((m) => m.method === 'thread/resume')?.params).toMatchObject({ threadId })
  })

  it('maps capabilities, usage, context, MCP and plugins; unsupported actions are flagged', async () => {
    const { store } = setup()
    const s = store.create()
    const caps = await s.capabilities()
    expect(caps.models.map((m) => m.value)).toEqual(['gpt-6.1-sol', 'gpt-6.1-mini'])
    expect(caps.account).toMatchObject({ email: 'ops@example.com', subscriptionType: 'ChatGPT edu' })
    expect(caps.skills).toEqual(['deploy-check'])
    expect(caps.commands.map((c) => c.name)).toEqual(['compact', 'review', 'goal', 'deploy-check'])
    expect((await s.planUsage()).windows.map((w) => [w.label, w.utilization])).toEqual([
      ['Current session (5-hour)', 21],
      ['Weekly', 8],
    ])
    expect((await s.context()).totalTokens).toBe(0)
    const done = idle(s)
    s.send('check the disk')
    await done
    expect(await s.context()).toMatchObject({ totalTokens: 2400, maxTokens: 272_000 })
    expect((await s.mcpServers())[0]).toMatchObject({ name: 'github', status: 'connected' })
    await expect(s.mcpAction('github', 'disable')).rejects.toThrow(/isn’t available/)
    await expect(s.rewind('x', true)).rejects.toThrow(/isn’t available/)

    const plugins = await s.plugins()
    expect(plugins.find((p) => p.id === 'github@openai-curated')).toMatchObject({ installed: false, marketplace: 'openai-curated' })
    await s.pluginAction('github@openai-curated', 'install')
    expect((await s.plugins()).find((p) => p.id === 'github@openai-curated')?.installed).toBe(true)
    await s.pluginAction('github@openai-curated', 'uninstall')
    expect((await s.plugins()).find((p) => p.id === 'github@openai-curated')?.installed).toBe(false)
  })

  it('is served under /api/codex with Codex modes, and 501s for unsupported actions', async () => {
    const { store: codexStore } = setup()
    const claude = new SessionStore({ dir: path.join(dir, 'claude'), queryFn: (() => { throw new Error('unused') }) as never, defaultCwd: '/srv' })
    cleanup.push(() => claude.closeAll())
    const app = createApp({ store: claude, codexStore, allowedUsers: [], defaultCwd: '/srv', fake: true, isLoopback: () => true })
    const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await app.request('/api/codex/health')).status).toBe(200)
    expect((await app.request('/api/codex/sessions', json({ mode: 'bypassPermissions' }))).status).toBe(400)
    expect((await app.request('/api/codex/sessions', json({ mode: 'full-access' }))).status).toBe(400)
    const s = (await (await app.request('/api/codex/sessions', json({ mode: 'untrusted' }))).json()) as SessionSummary
    expect(s.mode).toBe('untrusted')
    expect((await app.request(`/api/codex/sessions/${s.id}/rewind`, json({ userUuid: 'u', dryRun: true }))).status).toBe(501)
    expect((await app.request(`/api/codex/sessions/${s.id}/fork`, json({ atUuid: 'x' }))).status).toBe(400)
    expect((await app.request(`/api/codex/sessions/${s.id}/plugins`)).status).toBe(200)
    expect((await app.request(`/api/claude/sessions/${s.id}`)).status).toBe(404)
    expect((await app.request(`/api/claude/sessions/${s.id}/plugins`)).status).toBe(404)
  })
})

/** Codex as a service: SparkMan is one program on it, `window` another. */
function shared(opts: { allowBypass?: boolean; restMs?: number } = {}) {
  const fake = createFakeAppServer()
  const windows = new CodexWindows({ socket: '/run/codex.sock', ...createFakeCodexTmux(fake), tickMs: 5, stayMs: 10, freshMs: 0 })
  const links: CodexTransport[] = []
  const start = () => {
    const host = new CodexHost(
      () => {
        const link = fake()
        links.push(link)
        return link
      },
      { shared: true, retryMs: 10 },
    )
    const store: SessionStore = new SessionStore({
      dir, defaultCwd: '/srv', defaultMode: 'auto', allowBypass: opts.allowBypass,
      factory: (summary, events, hooks) => new CodexSession(summary, events, { ...hooks, host, allowBypass: opts.allowBypass, restMs: opts.restMs, window: () => windows.of(summary.threadId)?.session }),
    })
    host.onThread = (id) => {
      const known = store.list().find((s) => s.threadId === id)
      if (known) void (store.get(known.id) as CodexSession).follow()
    }
    const end = () => {
      store.closeAll()
      host.close()
    }
    cleanup.push(end)
    return { host, store, end }
  }
  const window = async (threadId: string) => {
    const codex = new RpcClient(fake())
    cleanup.push(() => codex.close())
    const asked: { method: string; answer: (r: unknown) => void }[] = []
    codex.onServerRequest((method) => new Promise((answer) => asked.push({ method, answer })))
    await codex.request('thread/resume', { threadId })
    return { asked, say: (text: string, more = {}) => codex.request('turn/start', { threadId, input: [{ type: 'text', text }], ...more }), codex }
  }
  return { ...start(), start, window, windows, drop: () => links.at(-1)!.close() }
}
const said = (s: { allEvents: () => EventEnvelope[] }) => s.allEvents().flatMap(({ event: e }) => (e.kind === 'user' || e.kind === 'assistant_text' ? [e.text] : []))
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5))
  expect(ok()).toBe(true)
}

describe('Codex as a service, shared with windows in terminals', () => {
  it('shows what is said in a window, once, and the messages from here once, too', async () => {
    const { store, window } = shared()
    const s = store.create()
    const first = idle(s)
    s.send('check the disk')
    await first
    const w = await window(s.summary.threadId!)
    const second = idle(s)
    await w.say('make a plan')
    await second
    expect(said(s)).toEqual(['check the disk', 'I’ll check that for you.', 'Root filesystem is 42% full (2.1 TB free).', 'make a plan', 'Plan is underway.'])
    expect(s.allEvents().filter((e) => e.event.kind === 'turn_end')).toHaveLength(2)
  })

  it('closes and opens again in the same window', async () => {
    const { store, windows } = shared()
    const s = store.create()
    const id = await s.share!()
    const before = await windows.open(id, 'notes', '/srv')
    const pid = windows.pidOf(id)
    await reopenIn(windows, s, async () => windows.open(await s.share!(), 'other', '/srv'))
    expect(windows.of(id)).toEqual(before)
    expect(windows.pidOf(id)).not.toBe(pid)
  })

  it('tells what somebody has begun to write from what Codex puts there', () => {
    const screen = (...box: string[]) => ['\u001b[2m• \u001b[0mDone.', '', ...box, '', '  \u001b[38;2;1;2;3mgpt high\u001b[39m'].join('\n')
    expect(readCodexDraft(screen('\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m'))).toBe('')
    expect(readCodexDraft(screen('\u001b[1m›\u001b[0m half a thought'))).toBe('half a thought')
    expect(readCodexDraft(screen('\u001b[1m›\u001b[0m half a thought that', '  goes on'))).toBe('half a thought that\ngoes on')
    expect(readCodexDraft('Select a model')).toBeNull()
  })

  it('takes an approval given in the window, and gives one the window is waiting for', async () => {
    const { store, window } = shared()
    const s = store.create({ mode: 'untrusted' })
    await s.share!()
    const w = await window(s.summary.threadId!)
    const asked = waitFor(s, 'permission_request')
    s.send('check the disk')
    const { requestId } = (await asked).event
    await until(() => w.asked.length === 1)
    const over = idle(s)
    w.asked[0].answer({ decision: 'accept' })
    await over
    expect(s.allEvents().find((e) => e.event.kind === 'permission_resolved')?.event).toMatchObject({ requestId, elsewhere: true })
    expect(s.decide(requestId, { behavior: 'allow' })).toBe(false)
    expect(said(s).at(-1)).toContain('42% full')

    const again = waitFor(s, 'permission_request')
    await w.say('check the disk')
    const { event } = await again
    expect(s.summary.state).toBe('running')
    const done = idle(s)
    s.decide(event.requestId, { behavior: 'deny' })
    await done
    expect(said(s).at(-1)).toBe('Okay — I won’t run that.')
  })

  it('goes along with the model, effort and mode chosen in the window, and tells it those chosen here', async () => {
    const { store, window } = shared()
    const s = store.create()
    await s.share!()
    const w = await window(s.summary.threadId!)
    const heard: unknown[] = []
    w.codex.onNotification((method, params) => method === 'thread/settings/updated' && heard.push((params as { threadSettings: unknown }).threadSettings))
    await w.codex.request('thread/settings/update', { threadId: s.summary.threadId, model: 'gpt-6.1-mini', effort: 'low', sandboxPolicy: { type: 'readOnly' } })
    await until(() => s.summary.mode === 'read-only')
    expect(s.summary).toMatchObject({ model: 'gpt-6.1-mini', options: { effort: 'low' } })
    await s.setMode('untrusted')
    await s.setModel('gpt-6.1-sol')
    await until(() => heard.length === 3)
    expect(heard.at(-1)).toMatchObject({ model: 'gpt-6.1-sol', approvalPolicy: 'untrusted', sandboxPolicy: { type: 'workspaceWrite' } })
    expect(s.allEvents().filter((e) => e.event.kind === 'mode')).toHaveLength(2)
  })

  it('never takes over full access from a window on a host that doesn’t allow it', async () => {
    const { store, window } = shared()
    const s = store.create()
    await s.share!()
    const w = await window(s.summary.threadId!)
    const told = waitFor(s, 'notice')
    await w.codex.request('thread/settings/update', { threadId: s.summary.threadId, approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } })
    expect((await told).event.text).toMatch(/Full access was chosen in the terminal/)
    expect(s.summary.mode).toBe('auto')
  })

  it('goes on after a restart of SparkMan: with what was said meanwhile, and with what still waits for an answer', async () => {
    const { store, end, start, window } = shared()
    const s = store.create({ mode: 'untrusted' })
    const asked = waitFor(s, 'permission_request')
    s.send('check the disk')
    const { requestId } = (await asked).event
    const w = await window(s.summary.threadId!)
    end()
    // still waiting: the restart hasn't answered it
    expect(w.asked).toHaveLength(1)

    const second = start()
    await second.host.rpc()
    const again = second.store.get(s.id)!
    await until(() => again.activity.asks)
    expect(again.summary.state).toBe('running')
    expect(again.allEvents().filter((e) => e.event.kind === 'permission_request')).toHaveLength(1)
    const over = idle(again)
    expect(again.decide(requestId, { behavior: 'allow' })).toBe(true)
    await over
    second.end()

    await w.say('make a plan')
    await until(() => w.asked.length === 1)
    await new Promise((r) => setTimeout(r, 20))
    const third = start()
    await third.host.rpc()
    const last = third.store.get(s.id)!
    await until(() => said(last).includes('Plan is underway.'))
    await until(() => last.allEvents().at(-1)?.event.kind === 'turn_end')
    expect(said(last)).toEqual(['check the disk', 'I’ll check that for you.', 'Root filesystem is 42% full (2.1 TB free).', 'make a plan', 'Plan is underway.'])
    // a mode chosen here isn't lost to the service's own
    expect(last.summary.mode).toBe('untrusted')
  })

  it('connects again when the connection was gone, without asking twice', async () => {
    const { store, drop, window } = shared()
    const s = store.create({ mode: 'untrusted' })
    const asked = waitFor(s, 'permission_request')
    s.send('check the disk')
    const { requestId } = (await asked).event
    drop()
    expect(s.decide(requestId, { behavior: 'allow' })).toBe(false)
    const w = await window(s.summary.threadId!)
    await until(() => w.asked.length === 1)
    await until(() => s.activity.asks)
    const over = idle(s)
    expect(s.decide(requestId, { behavior: 'allow' })).toBe(true)
    await over
    expect(s.allEvents().filter((e) => e.event.kind === 'permission_request' || e.event.kind === 'tool_use')).toHaveLength(2)
    expect(said(s).filter((t) => t.includes('42% full'))).toHaveLength(1)
  })

  it('sends a message written while the connection is gone, and ends no turn twice', async () => {
    const { store, drop } = shared()
    const s = store.create()
    const first = idle(s)
    s.send('check the disk')
    await first
    drop()
    s.send('make a plan')
    await until(() => said(s).includes('Plan is underway.') && s.summary.state === 'idle')
    expect(s.allEvents().filter((e) => e.event.kind === 'turn_end')).toHaveLength(2)
  })

  it('lets go of one that rests, and is back when a window goes on with it', async () => {
    const { store, host, window } = shared({ restMs: 20 })
    const s = store.create()
    const over = idle(s)
    s.send('check the disk')
    await over
    const w = await window(s.summary.threadId!)
    await until(() => !host.isLoaded(s.summary.threadId!))
    await w.say('make a plan')
    await until(() => said(s).includes('Plan is underway.'))
    expect(said(s).filter((t) => t === 'make a plan')).toHaveLength(1)
  })

  it('opens a session in tmux from the page: a new one by name, one that is there with its conversation, each only once', async () => {
    const { store, windows } = shared()
    const claude = new SessionStore({ dir: path.join(dir, 'claude'), queryFn: (() => { throw new Error('unused') }) as never, defaultCwd: '/srv' })
    cleanup.push(() => claude.closeAll())
    const app = createApp({ store: claude, codexStore: store, codexWindows: windows, allowedUsers: [], defaultCwd: dir, fake: true, isLoopback: () => true })
    const post = (url: string, body: unknown) => app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect(await (await app.request('/api/codex/health')).json()).toMatchObject({ windows: true })
    expect((await post('/api/codex/sessions', { cwd: dir, tmux: { name: ' ' } })).status).toBe(400)
    const res = await post('/api/codex/sessions', { cwd: dir, tmux: { name: 'new notes' } })
    expect(res.status).toBe(201)
    const s = (await res.json()) as SessionSummary
    expect(s).toMatchObject({ title: 'new notes', window: { session: 'new-notes' } })
    expect((await (await post(`/api/codex/sessions/${s.id}/window`, {})).json())).toEqual(s.window)
    const listed = (await (await app.request('/api/codex/sessions')).json()) as SessionSummary[]
    expect(listed.find((x) => x.id === s.id)?.window).toEqual(s.window)

    const other = (await (await post('/api/codex/sessions', { cwd: dir })).json()) as SessionSummary
    expect(other.window).toBeUndefined()
    expect(((await (await post(`/api/codex/sessions/${other.id}/window`, {})).json()) as { session: string }).session).toBe('New-session')
    expect((await post('/api/claude/sessions', { cwd: dir, tmux: {} })).status).toBe(400)
  })
})
