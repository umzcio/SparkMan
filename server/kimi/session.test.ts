// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ModelOption, PlanOfLogin, SessionSummary } from '../../src/host-sessions/protocol.ts'
import { createFakeKimi } from './fake-kimi.ts'
import { answer, answers, ask, createFakeHost, idle, kinds, notices, said, turns, users, wait } from './fake-sparkman.ts'
import { readTest, toModel, toUsage } from './host.ts'
import { WireReader } from './reader.ts'
import type { KimiSession } from './session.ts'
import { toCard, toResult } from './tools.ts'
import type { WireLine } from './types.ts'

let dir: string
let made: ReturnType<typeof createFakeHost> | null = null
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sm-kimi-'))
})
afterEach(() => {
  made?.end()
  made = null
  rmSync(dir, { recursive: true, force: true })
})

function setup(opts: Parameters<typeof createFakeHost>[1] = {}) {
  made = createFakeHost(dir, opts)
  const one = made.sparkman()
  return { ...made, ...one, create: (body = {}) => one.store.create(body) as KimiSession }
}
const PLAIN = { mode: 'yolo' as const }

describe('KimiSession', () => {
  it('asks before a command, runs it, shows the answer as it is written, and says how much it took', async () => {
    const { create, host } = setup()
    const s = create()
    let live = ''
    s.subscribe(({ event: e }) => e.kind === 'text_delta' && (live += e.text))
    s.send('How full is the disk?')
    expect(await ask(s)).toMatchObject({ toolName: 'Bash', input: { command: 'df -h /', description: 'Check disk usage' } })
    expect(s.activity).toMatchObject({ asks: true, tasks: 0 })
    await answer(s, { behavior: 'allow' })
    await turns(s, 1)
    expect(kinds(s).filter((k) => k !== 'model' && k !== 'effort')).toEqual(['user', 'status', 'session', 'tool_use', 'permission_request', 'permission_resolved', 'tool_result', 'context', 'thinking', 'assistant_text', 'checkpoint', 'turn_end', 'status'])
    expect(live).toBe('The root filesystem is **42% full**: 385 GB of 916 GB used.')
    expect(answers(s)).toEqual([live])
    expect(said(s).find((e) => e.kind === 'tool_result')).toMatchObject({ content: expect.stringMatching(/^Filesystem/) as string, isError: false })
    expect(s.summary).toMatchObject({ title: 'How full is the disk?', model: 'kimi-code/k3-swift', options: { effort: 'medium' }, threadId: expect.stringMatching(/^session_/) as string })
    expect(await s.context()).toMatchObject({ model: 'K3 Swift', totalTokens: 12_240, maxTokens: 262_144, categories: [{ name: 'System prompt' }, { name: 'Tools' }, { name: 'Your messages' }, { name: 'Its answers' }, { name: 'What tools gave back' }] })
    expect(host.records.all()).toHaveLength(1)
  })

  it('a no goes back to Kimi, and "for this session" asks no more', async () => {
    const { create, seen } = setup()
    const s = create()
    s.send('edit the notes')
    expect(await ask(s)).toMatchObject({ toolName: 'Edit', input: { file_path: path.join(dir, 'notes.md'), old_string: 'replicas: 2', new_string: 'replicas: 3' } })
    await answer(s, { behavior: 'deny' })
    await turns(s, 1)
    expect(said(s).find((e) => e.kind === 'tool_result')).toMatchObject({ isError: true, content: 'You didn’t allow this.' })
    expect(answers(s)).toEqual(['Okay, I left the file as it was.'])
    s.send('How full is the disk?')
    await answer(s, { behavior: 'allow', forSession: true })
    await turns(s, 2)
    expect(seen.at(-1)).toMatchObject({ body: { kind: 'approval', decision: 'approved', scope: 'session' } })
    s.send('And now?')
    await turns(s, 3)
    expect(said(s).filter((e) => e.kind === 'permission_request')).toHaveLength(2)
  })

  it('hands on its questions, and the answers with words of one’s own', async () => {
    const { create, seen } = setup()
    const s = create()
    s.send('ask me')
    const q = await ask(s)
    expect(q).toMatchObject({ toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which disk should I check?', multiSelect: false }, { multiSelect: true }] } })
    await answer(s, { behavior: 'allow', updatedInput: { answers: { 'Which disk should I check?': 'Data', 'What should I look at?': 'Space, Health, the noise' } } })
    await turns(s, 1)
    expect(seen.find((x) => x.at.includes('/interactions/'))).toMatchObject({ body: { answers: { q_0: { kind: 'single', option_id: 'opt_0_1' }, q_1: { kind: 'multi_with_other', option_ids: ['opt_1_0', 'opt_1_2'], other_text: 'the noise' } } } })
    expect(answers(s)).toEqual(['You picked Data and Space, Health, the noise.'])
    s.send('ask me')
    await answer(s, { behavior: 'deny' })
    await turns(s, 2)
    expect(answers(s).at(-1)).toBe('Okay, I’ll pick for you.')
  })

  it('shows its plan, goes ahead the way somebody picked, and hears what is wrong with it', async () => {
    const { create, seen } = setup()
    const s = create({ mode: 'plan' })
    s.send('two ways to free the disk')
    expect(await ask(s)).toMatchObject({ toolName: 'ExitPlanMode', input: { plan: expect.stringContaining('# Free up') as string, options: [{ label: 'Clear the cache only' }, { label: 'Clear the cache and old logs' }] } })
    await answer(s, { behavior: 'deny', message: 'Leave the logs alone' })
    await turns(s, 1)
    expect(seen.at(-1)).toMatchObject({ body: { decision: 'rejected', feedback: 'Leave the logs alone' } })
    expect(s.summary.mode).toBe('plan')
    s.send('two ways')
    await answer(s, { behavior: 'allow', mode: 'yolo', choice: 'Clear the cache only' })
    await turns(s, 2)
    expect(answers(s).at(-1)).toBe('I go ahead with “Clear the cache only”.')
    expect(s.summary.mode).toBe('yolo')
  })

  it('starts with the model, level and mode of the session, and changes them at once', async () => {
    const { create, seen } = setup()
    const s = create({ model: 'kimi-code/k3', options: { effort: 'max' }, mode: 'yolo' })
    s.send('How full is the disk?')
    await turns(s, 1)
    expect(seen.find((x) => x.at === '/sessions')?.body).toEqual({ workspace_root: dir, title: 'How full is the disk?', agent_config: { model: 'kimi-code/k3', thinking: 'max', plan_mode: false, permission_mode: 'yolo' } })
    expect(said(s).some((e) => e.kind === 'permission_request')).toBe(false)
    // one that doesn't have this level gets its own
    await s.setModel('kimi-code/k3-swift')
    expect(s.summary).toMatchObject({ model: 'kimi-code/k3-swift', options: { effort: 'medium' } })
    await s.setEffort('high')
    await s.setMode('manual')
    expect(seen.slice(-3).map((x) => x.body)).toEqual([{ agent_config: { model: 'kimi-code/k3-swift', thinking: 'medium' } }, { agent_config: { thinking: 'high' } }, { agent_config: { plan_mode: false, permission_mode: 'manual' } }])
    await expect(s.setModel('gone')).rejects.toThrow('doesn’t offer')
    s.renamed()
    await wait(() => expect(seen.at(-1)).toMatchObject({ body: { title: s.summary.title } }))
  })

  it('a message while it writes waits, one while a command runs goes along, and one can be taken back', async () => {
    const { create, seen } = setup()
    const s = create(PLAIN)
    s.send('a long answer')
    await wait(() => expect(s.activity.since).not.toBeNull())
    s.send('second')
    s.send('third')
    expect(await s.takeBack()).toEqual({ text: 'second\n\nthird', files: [] })
    s.send('fourth')
    await turns(s, 2)
    expect(users(s)).toEqual(['a long answer', 'fourth'])
    s.send('copy it later')
    await wait(() => expect(said(s).findLast((e) => e.kind === 'tool_use')).toMatchObject({ input: { command: expect.stringContaining('rsync') as string } }))
    s.send('and hurry')
    await wait(() => expect(seen.at(-1)).toMatchObject({ body: { delivery: 'steer' } }))
    await expect(s.takeBack()).rejects.toThrow('already read')
    await s.interrupt()
    await idle(s)
  })

  it('stops, with what it asked, and goes on afterwards', async () => {
    const { create } = setup()
    const s = create()
    s.send('How full is the disk?')
    await ask(s)
    s.send('one that is dropped')
    await s.interrupt()
    await turns(s, 1)
    expect(said(s).find((e) => e.kind === 'turn_end')).toMatchObject({ stopped: true })
    expect(s.activity.asks).toBe(false)
    expect(notices(s)).toContain('Dropped 1 waiting message.')
    s.send('a long answer')
    await turns(s, 2)
    expect(answers(s)).toHaveLength(1)
  })

  it('shows its helpers and what they ask, sends a command to the background, and stops it there', async () => {
    const { create, host } = setup()
    const s = create()
    s.send('let a helper look')
    expect(await ask(s)).toMatchObject({ toolName: 'Bash', input: { command: 'df -h /srv' }, agentId: 'agent-0' })
    expect(s.activity.tasks).toBe(1)
    await answer(s, { behavior: 'allow' })
    await turns(s, 1)
    expect(said(s).filter((e) => e.kind === 'task')).toMatchObject([{ status: 'running', description: 'Disk reader', subagentType: 'explore' }, { status: 'completed' }])
    expect(host.records.subagents(s.summary.threadId!, true)).toMatchObject([{ id: 'agent-0', name: 'Disk reader', state: 'done' }])
    s.send('copy the photos later')
    const call = await wait(() => {
      const e = said(s).findLast((x) => x.kind === 'tool_use')
      if (e?.kind !== 'tool_use' || !String(e.input.command).startsWith('rsync')) throw new Error('not yet')
      return e.toolUseId
    })
    await wait(async () => expect(await s.toBackground(call)).toBe(true))
    await turns(s, 2)
    expect(s.activity.tasks).toBe(1)
    const [id] = said(s).flatMap((e) => (e.kind === 'task' && e.description === 'Copy the photos' ? [e.taskId] : []))
    await s.stopTask(id)
    await wait(() => expect(said(s).findLast((e) => e.kind === 'task')).toMatchObject({ taskId: id, status: 'stopped' }))
    expect(await s.toBackground('gone')).toBe(false)
    await expect(s.stopTask(id)).rejects.toThrow('ended already')
  })

  it('goes on from an earlier message in a session of its own', async () => {
    const { create, store, seen } = setup()
    const s = create(PLAIN)
    s.send('one')
    await turns(s, 1)
    s.send('two')
    await turns(s, 2)
    const at = said(s).find((e) => e.kind === 'checkpoint')
    if (at?.kind !== 'checkpoint') throw new Error('no checkpoint')
    const f = store.fork(s.id, at.assistantUuid) as KimiSession
    expect(users(f)).toEqual(['one'])
    f.send('three')
    await turns(f, 2)
    expect(seen.find((x) => x.at.endsWith(':fork'))?.body).toEqual({ turn_index: 0, title: 'one (fork)' })
    expect(users(f)).toEqual(['one', 'three'])
    expect(f.summary.threadId).not.toBe(s.summary.threadId)
    expect(f.summary.forkAt).toBeUndefined()
  })

  it('knows its commands: room, goals and skills, and says so when there is none', async () => {
    const { create, seen } = setup()
    const s = create(PLAIN)
    s.send('a long answer')
    await turns(s, 1)
    s.send('/compact only the numbers')
    await turns(s, 2)
    expect(seen.find((x) => x.at.endsWith(':compact'))?.body).toEqual({ instruction: 'only the numbers' })
    expect(notices(s)).toContain('The conversation was summarized to make room.')
    s.send('/goal')
    await turns(s, 3)
    expect(notices(s).at(-1)).toMatch(/^No goal is set/)
    s.send('/tidy-notes in here')
    await turns(s, 4)
    expect(users(s).at(-1)).toBe('/tidy-notes in here')
    expect(answers(s).at(-1)).toBe('The notes are tidy.')
    s.send('/nope')
    await turns(s, 5)
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('no command /nope') as string })
    s.send('/srv/photos is what I mean, a long one')
    await turns(s, 6)
    expect(answers(s)).toHaveLength(3)
    const c = await s.capabilities()
    expect(c).toMatchObject({ skills: ['tidy-notes'], account: { email: 'you', subscriptionType: 'Allegretto' } })
    expect(c.commands.map((x) => x.name)).toEqual(['compact', 'goal', 'tidy-notes'])
  })

  it('works towards a goal until somebody drops it', async () => {
    const { create, seen } = setup()
    const s = create(PLAIN)
    s.send('/goal a long tidy-up')
    await wait(() => expect(notices(s)).toContainEqual(expect.stringMatching(/until this is reached: “a long tidy-up”/)))
    await wait(() => expect(answers(s)).toHaveLength(1))
    // it goes on by itself, so it isn't done
    expect(s.summary.state).toBe('running')
    s.send('/goal clear')
    await idle(s)
    expect(seen.at(-1)?.body).toEqual({ agent_config: { goal_control: 'cancel' } })
    expect(users(s)).toEqual(['/goal a long tidy-up', '/goal clear'])
  })

  it('says what went wrong: a limit, its end, and a conversation that is gone', async () => {
    const { create, crash } = setup()
    const s = create()
    s.send('limit')
    await turns(s, 1)
    expect(said(s).find((e) => e.kind === 'error')).toMatchObject({ message: 'You have reached your 5-hour limit.' })
    s.send('How full is the disk?')
    await ask(s)
    crash()
    await turns(s, 2)
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: 'Kimi stopped: it ended with code 1' })
    expect(s.activity).toMatchObject({ asks: false, since: null })
    s.send('a long answer')
    await turns(s, 3)
    expect(answers(s)).toHaveLength(1)
  })

  it('starts over when its own record is gone, and says so', async () => {
    const { create, stop, sparkman, records } = setup()
    const s = create()
    s.send('a long answer')
    await turns(s, 1)
    stop()
    rmSync(records.dir(s.summary.threadId!), { recursive: true })
    const t = sparkman().store.get(s.id) as KimiSession
    t.send('a long answer')
    await turns(t, 2)
    expect(notices(t).at(-1)).toMatch(/record of this conversation is gone/)
    expect(t.summary.threadId).not.toBe(s.summary.threadId)
  })

  it('goes on after SparkMan was started anew, without saying anything twice', async () => {
    const { create, stop, sparkman } = setup()
    const s = create(PLAIN)
    s.send('one')
    await turns(s, 1)
    stop()
    const t = sparkman().store.get(s.id) as KimiSession
    t.send('two')
    await turns(t, 2)
    expect(users(t)).toEqual(['one', 'two'])
    expect(answers(t)).toHaveLength(2)
    expect(new Set(t.allEvents().map((e) => e.seq)).size).toBe(t.allEvents().length)
  })

  it('lets go of the conversation, and of its server, when nobody writes for a while', async () => {
    const { first } = setup({ idleMs: 20 })
    const kimi = createFakeKimi({ home: first.records.home, idleMs: 20 })
    const { store } = made!.sparkman(kimi)
    const s = store.create(PLAIN) as KimiSession
    s.send('one')
    await turns(s, 1)
    await wait(() => expect(s.activity.since).toBeNull())
    await wait(() => expect(kimi.up()).toBe(false))
    s.send('two')
    await turns(s, 2)
    expect(answers(s)).toHaveLength(2)
  })

  it('says how to sign in', async () => {
    const { create, call } = setup({ signedOut: true })
    expect(await call('/models')).toMatchObject({ status: 500, body: { error: expect.stringContaining('kimi login') as string } })
    expect(create().summary.model).toBeNull()
  })
})

it('/api/kimi: models, plans, MCP servers, plugins, and the mode that asks nothing only when the host allows it', async () => {
  const { get, call } = setup()
  expect((await get<{ models: ModelOption[] }>('/models')).models ?? (await get<ModelOption[]>('/models'))).toMatchObject([{ value: 'kimi-code/k3-swift', displayName: 'K3 Swift', from: 'kimi', usual: true, supportedEffortLevels: ['low', 'medium', 'high'] }, { value: 'kimi-code/k3' }, { value: 'kimi-code/k2-quick' }])
  expect(JSON.stringify(await get<PlanOfLogin[]>('/plans'))).toContain('Allegretto')
  const { status, body: s } = await call<SessionSummary>('/sessions', { cwd: dir, model: 'kimi-code/k3' })
  expect(status).toBe(201)
  expect(await call(`/sessions/${s.id}/mode`, { mode: 'auto' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('Never ask is disabled') as string } })
  expect(await get(`/sessions/${s.id}/mcp`)).toEqual([{ name: 'files', scope: 'user', status: 'connected', tools: [{ name: 'read', description: 'Reads a file' }, { name: 'list', description: 'Lists a folder' }] }, { name: 'tickets', scope: 'user', status: 'failed', error: 'connect ECONNREFUSED', tools: [] }])
  expect(await get(`/sessions/${s.id}/plugins`)).toMatchObject([{ id: 'browser', name: 'Browser', installed: true }, { id: 'sheets', installed: false }])
})

describe('what Kimi says', () => {
  it('its models, its plan and its MCP servers', () => {
    expect(toModel({ provider: 'own', model: 'own/small' })).toEqual({ value: 'own/small', id: 'own/small', displayName: 'small', description: '', from: 'other' })
    expect(toUsage({ kind: 'ok', quota: { usages: { limit5h: { usedRatio: 0.5, resetAt: '2026-01-01T10:00:00Z' }, monthTotal: { usedRatio: 1.2 } } } })).toEqual({ available: true, subscriptionType: null, windows: [{ label: '5 hours', key: 'five_hour', utilization: 50, resetsAt: Date.UTC(2026, 0, 1, 10) }, { label: 'Monthly', utilization: 100, resetsAt: null }] })
    expect(toUsage({ kind: 'error', status: 401 })).toMatchObject({ available: false })
    expect(readTest({ success: false, output: 'OAuth is required' })).toMatchObject({ status: 'needs-auth' })
  })

  it('tools as the cards know them', () => {
    expect(toCard('Edit', { path: 'a.md', old_string: 'a', new_string: 'b' }, undefined, '/srv')).toEqual({ name: 'Edit', input: { file_path: '/srv/a.md', old_string: 'a', new_string: 'b' } })
    expect(toCard('TodoList', { todos: [{ title: 'Look', status: 'done' }] }, undefined, '/srv')).toEqual({ name: 'TodoWrite', input: { todos: [{ content: 'Look', status: 'completed' }] } })
    expect(toCard('mcp__files__read', undefined, { kind: 'generic', summary: 'read', detail: { path: '/a' } }, '/srv')).toEqual({ name: 'mcp__files__read', input: { path: '/a' } })
    expect(toResult('c', { output: 'x', isError: true }, false)).toMatchObject({ isError: true, content: 'x' })
  })

  it('a record that breaks off, a line nobody knows, and one that can’t be read', () => {
    const r = new WireReader('session_1', '/srv')
    const read = (l: object) => r.read(l as WireLine)
    expect(read({ type: 'turn.prompt', input: [{ type: 'text', text: 'All of it' }], origin: { kind: 'user', skillActivations: [{ skillName: 'tidy', skillArgs: 'now' }] }, turnId: 0 })).toEqual([{ kind: 'user', text: '/tidy now' }])
    expect(read({ type: 'something.new' })).toEqual([])
    expect(read({ type: 'context.append_loop_event' })).toEqual([])
    read({ type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: 'c', name: 'Bash', args: { command: 'ls' } } })
    expect(r.close().map((e) => e.kind)).toEqual(['tool_result', 'turn_end'])
    expect(r.lines).toBe(4)
  })
})

it('keeps the pictures of a message where they are, and hands them on', async () => {
  const { create, seen } = setup()
  const s = create(PLAIN)
  s.send('a long look', [{ mediaType: 'image/png', data: 'aGk=' }], { pictures: ['a.png'], files: [] })
  await turns(s, 1)
  expect(seen.find((x) => x.at.includes('/prompts/'))?.body).toEqual({ content: [{ type: 'text', text: 'a long look' }, { type: 'image', source: { kind: 'base64', media_type: 'image/png', data: 'aGk=' } }] })
  expect(said(s)[0]).toMatchObject({ kind: 'user', images: 1, pictures: ['a.png'] })
})
