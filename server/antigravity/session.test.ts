// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { limitsOf } from '../../src/host-sessions/limits.ts'
import type { AgentEvent, EventEnvelope, SessionSummary } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { createFakeAgy, FAKE_MODELS } from './fake-agy.ts'
import { readModels, readUsage } from './host.ts'
import type { AcpFrame } from './rpc.ts'
import { AntigravitySession } from './session.ts'
import { fillIn, questionsIn, toCard, toResult } from './tools.ts'
import type { AcpForm } from './types.ts'

let dir: string
const stores: SessionStore[] = []
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-agy-'))
})
afterEach(() => {
  for (const s of stores.splice(0)) s.closeAll()
  rmSync(dir, { recursive: true, force: true })
})

function setup(opts: { signedOut?: boolean; kept?: Set<string>; idleMs?: number } = {}) {
  const seen: AcpFrame[] = []
  const host = createFakeAgy({ seen: (f) => seen.push(f), signedOut: opts.signedOut, kept: opts.kept })
  let starts = 0
  const { start } = host
  host.start = (cwd) => (starts++, start(cwd))
  const store = new SessionStore({ dir, defaultCwd: '/srv', defaultMode: 'default', factory: (summary, events, hooks) => new AntigravitySession(summary, events, { ...hooks, host, quietMs: 30, ...(opts.idleMs ? { idleMs: opts.idleMs } : {}) }) })
  stores.push(store)
  const sent = (method: string) => seen.filter((f) => f.method === method).map((f) => f.params as Record<string, unknown>)
  return { store, host, seen, sent, starts: () => starts }
}

type Kind = AgentEvent['kind']
type Ev<K extends Kind> = Extract<AgentEvent, { kind: K }>
type Session = { subscribe: (fn: (e: EventEnvelope) => void) => () => void; allEvents: () => EventEnvelope[] }
function waitFor<K extends Kind>(s: Session, kind: K, pred: (e: Ev<K>) => boolean = () => true) {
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
const idle = (s: Session) => waitFor(s, 'status', (e) => e.state === 'idle')
const said = (s: Session) => s.allEvents().map((e) => e.event)
const last = (s: Session) => said(s).findLast((e) => e.kind === 'assistant_text')

describe('AntigravitySession', () => {
  it('asks before a command, runs it, and says how much it took', async () => {
    const { store, sent } = setup()
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('How full is the disk?')
    const ask = await asked
    expect(ask).toMatchObject({ toolName: 'Bash', input: { command: 'df -h /', description: 'Check disk usage' } })
    expect(s.activity.asks).toBe(true)
    const done = idle(s)
    s.decide(ask.requestId, { behavior: 'allow' })
    await done
    const events = said(s)
    expect(events.map((e) => e.kind).filter((k) => k !== 'text_delta')).toEqual(['user', 'status', 'session', 'commands_changed', 'thinking', 'tool_use', 'permission_request', 'permission_resolved', 'tool_result', 'assistant_text', 'context', 'turn_end', 'status'].filter((k) => k !== 'commands_changed'))
    expect(events.find((e) => e.kind === 'tool_result')).toMatchObject({ content: expect.stringMatching(/^Filesystem/) as string, isError: false })
    expect(events.find((e) => e.kind === 'turn_end')).toMatchObject({ costUsd: 0, tokens: 1240, isError: false })
    expect(s.summary).toMatchObject({ model: 'gemini-4-neon', threadId: expect.any(String) as string })
    expect(await s.context()).toMatchObject({ model: 'Gemini Neon', totalTokens: 13_240, maxTokens: 1_048_576 })
    // as it was: nothing had to be set
    expect(sent('session/set_config_option')).toEqual([])
  })

  it('looks things up in SparkMan without asking, and only there', async () => {
    const { store, host, sent } = setup()
    const server = { name: 'sparkman', command: 'node', args: ['bridge.mjs'], env: [] }
    host.lookups = () => ({ server, tools: ['mcp__sparkman__sparks'] })
    const s = store.create({})
    s.send('How many Sparks are up?')
    await idle(s)
    expect(sent('session/new')[0]).toMatchObject({ mcpServers: [server] })
    expect(said(s).filter((e) => e.kind === 'permission_request')).toEqual([])
    expect(said(s)).toContainEqual(expect.objectContaining({ kind: 'tool_use', name: 'mcp__sparkman__sparks', input: {} }))
    expect(said(s)).toContainEqual(expect.objectContaining({ kind: 'tool_result', content: expect.stringContaining('4 online'), isError: false }))
    // another one of the same server isn't known to only read
    host.lookups = () => ({ server, tools: ['mcp__sparkman__logs'] })
    s.send('And how many Sparks now?')
    expect((await waitFor(s, 'permission_request')).toolName).toBe('mcp__sparkman__sparks')
  })

  it('says so when a command was denied, and goes on', async () => {
    const { store } = setup()
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('check')
    const done = idle(s)
    s.decide((await asked).requestId, { behavior: 'deny' })
    await done
    expect(said(s).find((e) => e.kind === 'tool_result')).toMatchObject({ content: 'You didn’t allow this.', isError: true })
    // it says nothing more by itself
    expect(last(s)).toBeUndefined()
    expect(said(s)).toContainEqual(expect.objectContaining({ kind: 'notice', text: expect.stringContaining('Write what it should do instead') as string }))
  })

  it('hands on its questions, and the answers by their number', async () => {
    const { store } = setup()
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('ask me')
    const ask = await asked
    expect(ask).toMatchObject({ toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which disk should I check?', multiSelect: false, options: [{ label: 'Root' }, { label: 'Data' }] }, { multiSelect: true }] } })
    const done = idle(s)
    s.decide(ask.requestId, { behavior: 'allow', updatedInput: { answers: { 'Which disk should I check?': 'Data', 'What should I look at?': 'Space, Health, the cable' } } })
    await done
    expect(last(s)).toMatchObject({ text: 'You picked {"q1":"2","q2":["1","3"],"q2_other":"the cable"}.' })
    expect(said(s).some((e) => e.kind === 'tool_use')).toBe(false)
  })

  it('starts with the model, level and mode of the session, and again after it was away', async () => {
    const kept = new Set<string>()
    const { store, sent, starts } = setup({ kept, idleMs: 20 })
    const s = store.create({ model: 'gemini-4-carbon', mode: 'accept-edits', options: { effort: 'low' } })
    let done = idle(s)
    s.send('edit the notes')
    await done
    expect(said(s).some((e) => e.kind === 'permission_request')).toBe(false)
    // its link leads to the file viewer
    expect(last(s)).toMatchObject({ text: 'Done: there are three replicas now, in [notes.md](/srv/notes.md).' })
    const set = [['model', 'gemini-4-carbon'], ['thought_level', 'low'], ['mode', 'accept-edits']]
    const wanted = () => sent('session/set_config_option').map((p) => [p.configId, p.value])
    expect(wanted()).toEqual(set)
    await expect.poll(() => s.activity.since).toBeNull()
    done = idle(s)
    s.send('edit them again')
    await done
    expect(starts()).toBe(2)
    expect(sent('session/resume')).toMatchObject([{ sessionId: s.summary.threadId, cwd: '/srv' }])
    expect(wanted()).toEqual([...set, ...set])
    // a level the next model doesn't have is left alone
    await s.setModel('gemini-pro-orchestrator')
    done = idle(s)
    s.send('edit them again')
    await done
    expect(wanted().slice(6).map(([id]) => id)).not.toContain('thought_level')
  })

  it('starts over when its own record is gone, and says so', async () => {
    const kept = new Set<string>()
    const { store } = setup({ kept, idleMs: 20 })
    const s = store.create({ mode: 'accept-edits' })
    let done = idle(s)
    s.send('edit')
    await done
    const before = s.summary.threadId
    await expect.poll(() => s.activity.since).toBeNull()
    kept.clear()
    done = idle(s)
    s.send('edit')
    await done
    expect(s.summary.threadId).not.toBe(before)
    expect(said(s)).toContainEqual(expect.objectContaining({ kind: 'notice', text: expect.stringContaining('doesn’t remember') as string }))
  })

  it('a message while it works waits for the end of a sentence, a command and one behind a question for the end of those', async () => {
    const { store, sent } = setup()
    const s = store.create({ mode: 'accept-edits' })
    let done = idle(s)
    const writes = waitFor(s, 'text_delta')
    s.send('a long answer')
    await writes
    s.send('edit the notes')
    s.send('/usage')
    expect(said(s).filter((e) => e.kind === 'user')).toHaveLength(1)
    await done
    // nothing was cut in two
    expect(said(s).find((e) => e.kind === 'assistant_text')).toMatchObject({ text: expect.stringMatching(/^word0 .* word59$/) as string })
    expect(said(s).filter((e) => e.kind === 'user').map((e) => e.text)).toEqual(['a long answer', 'edit the notes', '/usage'])
    expect(said(s).filter((e) => e.kind === 'turn_end')).toHaveLength(3)

    const asked = waitFor(s, 'permission_request')
    s.send('check')
    const ask = await asked
    s.send('edit the notes')
    expect(sent('session/prompt')).toHaveLength(4)
    expect(await s.takeBack!()).toEqual({ text: 'edit the notes', files: [] })
    s.send('edit the notes')
    done = idle(s)
    s.decide(ask.requestId, { behavior: 'allow' })
    // while the command runs, it gets it at once
    expect(sent('session/prompt')).toHaveLength(5)
    await done
    expect(said(s).filter((e) => e.kind === 'turn_end')).toHaveLength(4)
    expect(last(s)).toMatchObject({ text: expect.stringContaining('three replicas') as string })
  })

  it('keeps a message that came just as it was about to ask', async () => {
    const { store, sent } = setup()
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    const off = s.subscribe(({ event }) => {
      if (event.kind !== 'tool_use') return
      off()
      s.send('and a long answer')
    })
    s.send('check')
    const ask = await asked
    expect(sent('session/prompt')).toHaveLength(2)
    const done = idle(s)
    s.decide(ask.requestId, { behavior: 'allow' })
    await done
    expect(sent('session/prompt')).toHaveLength(3)
    expect(said(s).filter((e) => e.kind === 'user').map((e) => e.text)).toEqual(['check', 'and a long answer'])
    expect(said(s).filter((e) => e.kind === 'turn_end')).toHaveLength(1)
    expect(said(s).some((e) => e.kind === 'error')).toBe(false)
  })

  it('stops, with what it asked, and goes on afterwards', async () => {
    const { store } = setup()
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('check')
    await asked
    await s.interrupt()
    expect(s.summary.state).toBe('idle')
    expect(said(s).findLast((e) => e.kind === 'permission_resolved')).toMatchObject({ behavior: 'deny' })
    expect(said(s).findLast((e) => e.kind === 'turn_end')).toMatchObject({ stopped: true, isError: false })
    const done = idle(s)
    s.send('/usage')
    await done
    expect(last(s)).toMatchObject({ text: expect.stringContaining('82%') as string })
  })

  it('changes the mode at once, follows it when it changes by itself, and has no other', async () => {
    const { store, sent } = setup()
    const s = store.create({ mode: 'plan' })
    const done = idle(s)
    s.send('make a plan')
    await done
    expect(s.summary.mode).toBe('default')
    await s.setMode('accept-edits')
    expect(sent('session/set_mode')).toMatchObject([{ modeId: 'accept-edits' }])
    expect(said(s).filter((e) => e.kind === 'mode').map((e) => e.mode)).toEqual(['default', 'accept-edits'])
    await expect(s.setMode('bypassPermissions')).rejects.toThrow('Unknown mode')
  })

  it('shows what a helper runs, and what it does later by itself', async () => {
    const { store } = setup({ idleMs: 10 })
    const s = store.create()
    const asked = waitFor(s, 'permission_request')
    s.send('ask a helper')
    let done = idle(s)
    s.decide((await asked).requestId, { behavior: 'allow' })
    await done
    expect(said(s).filter((e) => e.kind === 'tool_use').map((e) => e.name)).toEqual(['Agent', 'Bash'])
    done = idle(s)
    s.send('look later')
    await done
    // the process stays: without it, there is no later
    expect(s.activity.tasks).toBe(1)
    await expect.poll(() => said(s).filter((e) => e.kind === 'turn_end').length).toBe(3)
    expect(last(s)).toMatchObject({ text: 'I looked again: nothing has changed.' })
    expect(s.summary.state).toBe('idle')
  })

  it('makes room without a word, and says what went wrong', async () => {
    const { store } = setup()
    const s = store.create()
    const turn = async (text: string) => {
      const done = idle(s)
      s.send(text)
      await done
    }
    await turn('/compact')
    expect(said(s)).toContainEqual(expect.objectContaining({ kind: 'notice', text: expect.stringContaining('summarized') as string }))
    await turn('over the limit')
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: 'You have reached your 5-hour limit for Gemini models.' })
    await turn('crash')
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: 'Antigravity stopped: out of memory' })
    await turn('/usage')
    expect(said(s).findLast((e) => e.kind === 'turn_end')).toMatchObject({ isError: false })
  })

  it('says how to sign in', async () => {
    const { store } = setup({ signedOut: true })
    const s = store.create()
    const done = idle(s)
    s.send('hello')
    await done
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('agy login') as string })
  })

  it('tells its own commands from skills', async () => {
    const { store } = setup()
    const s = store.create()
    expect((await s.capabilities()).commands.map((c) => c.name)).toContain('compact')
    const done = idle(s)
    s.send('/usage')
    await done
    const caps = await s.capabilities()
    expect(caps.skills).toEqual(['tidy-notes'])
    expect(caps.commands.find((c) => c.name === 'goal')).toMatchObject({ builtin: true })
    expect(caps.account).toMatchObject({ subscriptionType: 'Google AI Ultra' })
  })
})

describe('what agy prints', () => {
  it('one model with its levels, in the order they go up', () => {
    expect(FAKE_MODELS[0]).toEqual({ value: 'gemini-4-neon', id: 'gemini-4-neon', displayName: 'Gemini Neon', description: '', from: 'gemini', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' })
    expect(FAKE_MODELS.map((m) => [m.displayName, m.from, m.defaultEffort])).toEqual([['Gemini Neon', 'gemini', 'high'], ['Gemini Carbon', 'gemini', 'high'], ['Orchestrator (Carbon)', 'gemini', undefined], ['Claude Sonnet 5.5', 'claude', 'medium']])
    expect(readModels('Fetching available models...\n')).toEqual([])
  })

  it('what is left of the plan becomes what is used', () => {
    const buckets = [
      { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.75, reset_time: '2027-01-02T04:14:48Z' },
      { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1 },
    ]
    const plans = readUsage(JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets }, { name: 'Claude and GPT models', buckets: [] }] } } }))
    expect(plans[0]).toEqual({ profile: 'Gemini', usage: { available: true, subscriptionType: null, windows: [{ key: 'five_hour', label: '5 hours', utilization: 0, resetsAt: null }, { key: 'seven_day', label: 'Weekly', utilization: 25, resetsAt: Date.parse('2027-01-02T04:14:48Z') }] } })
    expect(limitsOf(plans, 'claude-sonnet-5-5')?.profile).toBe('Claude and GPT')
    expect(limitsOf(plans, null)?.profile).toBe('Gemini')
  })
})

describe('its tools', () => {
  it('as the cards know them', () => {
    const card = (name: string, rawInput: Record<string, unknown>) => toCard({ toolCallId: 'c', name, rawInput }, '/srv')
    expect(card('edit_file', { Path: 'a.txt', Target: 'one', Replacement: '1' })).toEqual({ name: 'Edit', input: { file_path: '/srv/a.txt', old_string: 'one', new_string: '1' } })
    expect(card('edit_file', { Path: '/x/a.txt', Edits: [{ Target: 'a', Replacement: 'b' }, { Target: 'c', Replacement: 'd' }] })).toMatchObject({ name: 'MultiEdit', input: { edits: [{ old_string: 'a' }, { new_string: 'd' }] } })
    expect(card('write_file', { Path: 'a.txt', Content: 'x' })).toEqual({ name: 'Write', input: { file_path: '/srv/a.txt', content: 'x' } })
    expect(card('manage_task', { Action: 'list' })).toEqual({ name: 'Manage task', input: { Action: 'list' } })
  })

  it('a command’s output without the lines around it, unless it failed', () => {
    const result = (text: string, exit_code: number) => toResult({ toolCallId: 'c', status: 'completed', content: [{ type: 'content', content: { type: 'text', text } }], rawOutput: { exit_code } }, false)
    expect(result('Duration: 4s\nCommand exited with code 0.\n\nCommand output:\nlate\r\n', 0)).toMatchObject({ content: 'late\n', isError: false })
    expect(result('Command exited with code 2.\n\nCommand output:\nno such file\r\n', 2)).toMatchObject({ content: 'no such file\nExit code 2', isError: true })
  })

  it('answers that have commas in them, and a form it has no place for', () => {
    const form: AcpForm = { requestedSchema: { properties: { q1: { type: 'array', title: 'Which?', items: { anyOf: [{ const: '1', title: 'Fast' }, { const: '2', title: 'Fast, but loud' }] } }, q1_other: { type: 'string' } } } }
    const questions = questionsIn(form)
    expect(questions).toHaveLength(1)
    expect(fillIn(form, questions, { 'Which?': 'Fast, but loud, Fast' })).toEqual({ q1: ['2', '1'] })
    expect(fillIn(form, questions, { 'Which?': 'neither' })).toEqual({ q1_other: 'neither' })
    expect(questionsIn({ requestedSchema: { properties: { n: { type: 'number', title: 'How many?' } } } })).toEqual([])
  })
})

it('/api/antigravity: models, plans and a session with one of them', async () => {
  const { store, host } = setup()
  const make = (h: typeof host) => createApp({ store, antigravity: { store, models: h.models, plans: h.plans }, allowedUsers: [], allowBypass: false, defaultCwd: '/', fake: true, isLoopback: () => true })
  const app = make(host)
  const get = async (p: string) => (await app.request(`/api/antigravity${p}`)).json() as Promise<Record<string, unknown>[]>
  const post = (body: unknown) => app.request('/api/antigravity/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await get('/models')).map((m) => m.value)).toContain('gemini-4-neon')
  expect((await get('/plans')).map((p) => p.profile)).toEqual(['Gemini', 'Claude and GPT'])
  const res = await post({ cwd: '/', model: 'claude-sonnet-5-5', mode: 'accept-edits' })
  expect(res.status).toBe(201)
  expect((await res.json()) as SessionSummary).toMatchObject({ model: 'claude-sonnet-5-5', mode: 'accept-edits' })
  expect((await post({ cwd: '/', model: 'gpt-5' })).status).toBe(400)
  expect((await post({ cwd: '/', mode: 'bypassPermissions' })).status).toBe(400)

  const out = await make(createFakeAgy({ signedOut: true })).request('/api/antigravity/models')
  expect(out.status).toBe(500)
  expect(await out.json()).toMatchObject({ error: expect.stringContaining('agy login') as string })
})
