// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AcpFrame } from '../host-sessions/acp.ts'
import { createFakeGrok } from './fake-grok.ts'
import { answer, answers, ask, createFakeHost, idle, kinds, notices, said, turns, users, wait } from './fake-sparkman.ts'
import type { GrokSession } from './session.ts'

let dir: string
let made: ReturnType<typeof createFakeHost> | null = null
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sm-grok-'))
})
afterEach(() => {
  made?.end()
  made = null
  rmSync(dir, { recursive: true, force: true })
})

/** One session, and what goes to Grok for it. */
function setup(body: Record<string, unknown> = {}, opts: { idleMs?: number; signedOut?: boolean } = {}) {
  made = createFakeHost(dir, opts)
  const seen: AcpFrame[] = []
  const one = made.sparkman(createFakeGrok({ records: made.records, delayMs: 3, seen: (f) => seen.push(f), ...opts }))
  const s = one.store.create({ cwd: dir, ...body }) as GrokSession
  const sent = (method: string) => seen.flatMap((f) => (f.method === method ? [f.params as Record<string, unknown>] : []))
  return { ...one, records: made.records, s, sent }
}
const results = (s: GrokSession) => said(s).flatMap((e) => (e.kind === 'tool_result' ? [e] : []))
/** Until it has begun to answer: what it hasn't finished is only passed on. */
const writing = (s: GrokSession) => new Promise<void>((resolve) => s.subscribe(({ event }) => event.kind === 'text_delta' && resolve()))
const allow = { behavior: 'allow' } as const

describe('a Grok session', () => {
  it('asks before a command, and not again about one that is allowed for good', async () => {
    const { s, sent } = setup()
    s.send('How full is the disk?')
    expect(await ask(s)).toMatchObject({ toolName: 'Bash', input: { command: 'df -h /' }, always: { rules: ['df -h /'], lasts: 'folder' } })
    expect(s.activity.asks).toBe(true)
    await answer(s, { ...allow, always: true })
    await turns(s, 1)
    expect(kinds(s)).toEqual(['user', 'status', 'session', 'thinking', 'tool_use', 'permission_request', 'permission_resolved', 'tool_result', 'assistant_text', 'context', 'checkpoint', 'turn_end', 'status'])
    expect(results(s)).toMatchObject([{ isError: false, content: expect.stringMatching(/42% \/\s*$/) }])
    s.send('and once more')
    await turns(s, 2)
    expect(kinds(s).filter((k) => k === 'permission_request')).toHaveLength(1)
    expect(await s.context()).toMatchObject({ maxTokens: 256_000, totalTokens: 14_480 })
    // the lookups come with it, and nothing asks about them
    expect(sent('session/new')).toHaveLength(1)
    expect(s.summary).toMatchObject({ title: 'How full is the disk?', model: 'grok-5' })
  })

  it('says what a no means: Grok ends its turn', async () => {
    const { s } = setup()
    s.send('edit the notes')
    expect(await ask(s)).toMatchObject({ toolName: 'Edit', input: { old_string: 'replicas: 2', new_string: 'replicas: 3' }, always: { edits: true, lasts: 'session', within: dir } })
    await answer(s, { behavior: 'deny' })
    await turns(s, 1)
    expect(results(s)).toMatchObject([{ isError: true }])
    expect(notices(s).at(-1)).toContain('Write what it should do instead')
    s.send('edit the notes')
    await answer(s, { ...allow, always: true })
    await turns(s, 2)
    s.send('edit them again')
    await turns(s, 3)
    expect(answers(s).at(-1)).toContain('three replicas')
  })

  it('takes answers to its questions, with words of one’s own, or none', async () => {
    const { s } = setup()
    s.send('ask me')
    expect(await ask(s)).toMatchObject({ toolName: 'AskUserQuestion', input: { questions: [{ options: [{ label: 'Root' }, { label: 'Data' }] }, { multiSelect: true }] } })
    await answer(s, { ...allow, updatedInput: { answers: { 'Which disk should I check?': 'The backup disk', 'What should I look at?': 'Space, Health' } } })
    await turns(s, 1)
    expect(answers(s)).toEqual(['You picked The backup disk, then Space and Health.'])
    s.send('ask me')
    await answer(s, { behavior: 'deny' })
    await turns(s, 2)
    expect(answers(s).at(-1)).toBe('Okay, I’ll pick for you.')
  })

  it('changes its plan, and goes ahead in the mode somebody picked', async () => {
    const { s, sent } = setup({ mode: 'plan' })
    s.send('check the disk')
    expect(await ask(s)).toMatchObject({ toolName: 'ExitPlanMode', input: { plan: expect.stringContaining('# Check the disk') } })
    await answer(s, { behavior: 'deny', message: 'Look at the speed, too' })
    await wait(() => expect(answers(s)).toEqual(['Changed: Look at the speed, too']))
    await answer(s, { ...allow, mode: 'auto-review' })
    await turns(s, 1)
    expect(s.summary.mode).toBe('auto-review')
    expect(sent('_x.ai/yolo_mode_changed').at(-1)).toMatchObject({ auto_mode: true, yolo_mode: false })
    s.send('How full is the disk?')
    await turns(s, 2)
    expect(kinds(s).filter((k) => k === 'permission_request')).toHaveLength(2)
  })

  it('starts in its mode, with its model and how hard it thinks', async () => {
    const { s, sent, records } = setup({ mode: 'always-approve', model: 'grok-5-fast', options: { effort: 'low' } })
    s.send('How full is the disk?')
    await turns(s, 1)
    expect(sent('session/new')[0]).toMatchObject({ cwd: dir, _meta: { yoloMode: true } })
    expect(records.of(s.summary.threadId!)).toMatchObject({ model: 'grok-5-fast', effort: 'low' })
    expect(kinds(s)).not.toContain('permission_request')
    await s.setEffort('high')
    await s.setModel('composer-3')
    await s.setMode('ask')
    s.send('How full is it now?')
    await turns(s, 2)
    expect(records.of(s.summary.threadId!)).toMatchObject({ model: 'composer-3' })
    expect(answers(s).at(-1)).toContain('I would look with')
  })

  it('passes on what is written while it works', async () => {
    const { s } = setup()
    s.send('a long one')
    await writing(s)
    s.send('and mind the fans')
    expect(s.allEvents().at(-1)!.event.kind).not.toBe('turn_end')
    await turns(s, 1)
    expect(users(s)).toEqual(['a long one', 'and mind the fans'])
    expect(answers(s)).toEqual([expect.stringContaining('word59'), 'I’ll mind that: and mind the fans'])
  })

  it('stops, together with what it hadn’t read yet', async () => {
    const { s } = setup()
    s.send('a long one')
    await writing(s)
    s.send('never mind')
    await s.interrupt()
    await idle(s)
    expect(said(s).find((e) => e.kind === 'turn_end')).toMatchObject({ stopped: true })
    await new Promise((r) => setTimeout(r, 80))
    expect(answers(s).join()).not.toContain('One more thing done')
    s.send('How full is the disk?')
    await answer(s, allow)
    await idle(s)
    expect(answers(s).at(-1)).toContain('42% full')
  })

  it('has helpers, and work that goes on in the background', async () => {
    const { s } = setup({ mode: 'auto-review' })
    s.send('let a helper look')
    await turns(s, 1)
    expect(said(s).filter((e) => e.kind === 'task')).toMatchObject([{ status: 'running', description: 'Read the disk', subagentType: 'explore' }, { status: 'completed' }])
    s.send('look again later')
    await turns(s, 3)
    expect(answers(s).at(-1)).toBe('I looked again: nothing has changed.')
    // a command that is in the way goes there, too
    s.send('wait for it')
    const call = await wait(() => {
      const one = said(s).findLast((e) => e.kind === 'tool_use')
      if (one?.kind !== 'tool_use' || one.input.command !== 'sleep 60') throw new Error('not yet')
      return one.toolUseId
    })
    expect(await s.toBackground(call)).toBe(true)
    await turns(s, 4)
    expect(answers(s).at(-1)).toBe('It goes on without me.')
    expect(s.activity.tasks).toBe(1)
    await s.stopTask(call)
    await wait(() => expect(s.activity.tasks).toBe(0))
    expect(said(s).findLast((e) => e.kind === 'task')).toMatchObject({ status: 'stopped' })
  })

  it('summarizes, says what went wrong, and has its commands and servers', async () => {
    const { s } = setup()
    s.send('/compact')
    await turns(s, 1)
    expect(notices(s)).toContain('The conversation was summarized to make room.')
    s.send('a limit')
    await turns(s, 2)
    expect(said(s).find((e) => e.kind === 'error')).toMatchObject({ message: 'You have reached your usage limit' })
    const names = (await s.capabilities()).commands.map((c) => c.name)
    expect(names).toEqual(expect.arrayContaining(['compact', 'goal', 'loop', 'tidy-notes']))
    expect(names).not.toContain('always-approve')
    expect(await s.mcpServers()).toMatchObject([{ name: 'issues' }, { name: 'calendar' }])
    await s.mcpAction('issues', 'disable')
    expect((await s.mcpServers())[0]).toMatchObject({ status: 'disabled' })
    expect(await s.planUsage()).toMatchObject({ available: true, windows: [{ label: 'Weekly', utilization: 37 }] })
  })

  it('is forked at an answer', async () => {
    const { s, store, records } = setup({ mode: 'auto-review' })
    for (const [i, text] of ['edit the notes', 'How full is the disk?', 'a long one'].entries()) {
      s.send(text)
      await turns(s, i + 1)
    }
    const at = said(s).flatMap((e) => (e.kind === 'checkpoint' ? [e.assistantUuid] : []))[1]
    const f = store.fork(s.id, at) as GrokSession
    f.send('and now?')
    await turns(f, 3)
    expect(f.summary.threadId).not.toBe(s.summary.threadId)
    expect(records.of(f.summary.threadId!)!.turns.map((t) => t.text)).toEqual(['edit the notes', 'How full is the disk?', 'and now?'])
    expect(users(s)).toHaveLength(3)
  })

  it('ends its process after a while, and goes on with the next message', async () => {
    const { s, sent } = setup({ mode: 'auto-review' }, { idleMs: 30 })
    s.send('How full is the disk?')
    await turns(s, 1)
    await new Promise((r) => setTimeout(r, 90))
    s.send('and now?')
    await turns(s, 2)
    expect([sent('session/new').length, sent('session/resume').length]).toEqual([1, 1])
    s.send('crash')
    await turns(s, 3)
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('out of memory') })
    s.send('and now?')
    await turns(s, 4)
    expect(answers(s)).toHaveLength(3)
  })

  it('says who has to sign in, and where', async () => {
    const { s, call } = setup({}, { signedOut: true })
    s.send('hello')
    await turns(s, 1)
    expect(said(s).find((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('grok login') })
    expect(await call('/models')).toMatchObject({ body: { error: expect.stringContaining('grok login') } })
  })

  it('only runs without asking where that is allowed', async () => {
    const { call } = setup()
    expect((await call('/sessions', { cwd: dir, mode: 'always-approve' })).status).toBe(400)
    expect((await call('/sessions', { cwd: dir, mode: 'yolo' })).status).toBe(400)
    expect((await call('/sessions', { cwd: dir, mode: 'plan' })).status).toBeLessThan(300)
  })
})
