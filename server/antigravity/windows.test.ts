// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, PermissionDecisionBody, SessionSummary } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { reopenIn } from '../host-sessions/restarts.ts'
import { createFakeAgy } from './fake-agy.ts'
import { createFakeAgyWindows } from './fake-window.ts'
import type { AcpFrame } from './rpc.ts'
import { readAgyScreen } from './screen.ts'
import { AntigravitySession } from './session.ts'
import { listOf } from './tools.ts'
import { picks } from '../host-sessions/picks.ts'

let dir: string
const ends: (() => void)[] = []
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sm-agy-'))
})
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end()
  rmSync(dir, { recursive: true, force: true })
})

/** One tmux with its windows, and as many SparkMans in a row as somebody wants. */
function setup() {
  const kept = new Set<string>()
  const fake = createFakeAgyWindows({ delayMs: 4, home: path.join(dir, 'home'), freshMs: 0, tickMs: 5, everyMs: 10, typeMs: 3 })
  ends.push(fake.quit)
  const sparkman = () => {
    const seen: AcpFrame[] = []
    const host = createFakeAgy({ kept, seen: (f) => seen.push(f) })
    const windows = (host.windows = fake.again())
    const store = new SessionStore({ dir, defaultCwd: dir, defaultMode: 'default', factory: (summary, events, hooks) => new AntigravitySession(summary, events, { ...hooks, host, quietMs: 30, arriveMs: 150, filesDir: path.join(dir, 'files', summary.id) }) })
    windows.follow = async (conversation) => {
      const known = store.list().find((s) => s.threadId === conversation)
      if (known) await (store.get(known.id) as AntigravitySession).follow()
    }
    windows.before = () => store.list().flatMap((s) => (s.transcriptSeq !== undefined && s.threadId ? [s.threadId] : []))
    const quit = [windows.watch(15), () => store.closeAll()]
    const stop = () => quit.splice(0).forEach((fn) => fn())
    ends.push(stop)
    return { store, windows, stop, prompts: () => seen.filter((f) => f.method === 'session/prompt').length }
  }
  return { sparkman, fake }
}

type S = AntigravitySession
const said = (s: S) => s.allEvents().map((e) => e.event)
const users = (s: S) => said(s).flatMap((e) => (e.kind === 'user' ? [e.text] : []))
const answers = (s: S) => said(s).flatMap((e) => (e.kind === 'assistant_text' ? [e.text] : []))
const results = (s: S) => said(s).flatMap((e) => (e.kind === 'tool_result' ? [e] : []))
const wait = <T>(fn: () => T) => vi.waitFor(fn, { timeout: 4000, interval: 5 })
const turns = (s: S, n: number) => wait(() => {
  expect(said(s).filter((e) => e.kind === 'turn_end')).toHaveLength(n)
  expect(s.summary.state).toBe('idle')
})
type Asked = Extract<AgentEvent, { kind: 'permission_request' }>
const open_ = (s: S) => said(s).filter((e): e is Asked => e.kind === 'permission_request' && !said(s).some((r) => r.kind === 'permission_resolved' && r.requestId === e.requestId))
const ask = (s: S) => wait(() => {
  const [one] = open_(s)
  if (!one) throw new Error('nothing is asked')
  return one
})
const answer = async (s: S, body: PermissionDecisionBody) => s.decide((await ask(s)).requestId, body)

async function open(one: ReturnType<ReturnType<typeof setup>['sparkman']>, body = {}) {
  const s = one.store.create(body) as S
  await one.windows.open(await s.share(), 'notes', dir)
  await wait(() => expect(one.windows.of(s.summary.threadId)?.session).toBe('notes'))
  return s
}

describe('an Antigravity session in tmux', () => {
  it('closes and opens again in the same window, with what stood half-written in its box', async () => {
    const { sparkman, fake } = setup()
    const one = sparkman()
    const { windows } = one
    const s = await open(one)
    const tui = () => fake.tui(s.summary.threadId!)!
    const was = tui()
    const before = windows.of(s.summary.threadId)
    tui().paste('half a thought')
    await reopenIn(windows, s, async () => windows.open(await s.share(), 'other', dir))
    expect(windows.of(s.summary.threadId)).toEqual(before)
    expect(tui()).not.toBe(was)
    expect(tui().screen()).toContain('half a thought')
    expect(said(s).flatMap((e) => (e.kind === 'notice' ? [e.text] : []))).toContain('Antigravity starts anew in its window.')
    // it is the window that goes on with it
    tui().key('C-u')
    s.send('How full is the disk?')
    await wait(() => expect(tui().screen()).toContain('How full is the disk?'))
    expect(s.windowed).toBe(true)
  })

  it('stays open with several half-written lines, which can’t be read back', async () => {
    const { sparkman, fake } = setup()
    const one = sparkman()
    const { windows } = one
    const s = await open(one)
    const tui = () => fake.tui(s.summary.threadId!)!
    const was = tui()
    tui().paste('one\ntwo')
    await expect(reopenIn(windows, s, async () => windows.open(await s.share(), 'other', dir))).rejects.toThrow('half-written message')
    expect(tui()).toBe(was)
  })

  it('is started with its conversation, its settings and its folder', async () => {
    const { sparkman } = setup()
    const one = sparkman()
    mkdirSync(path.join(dir, 'home'), { recursive: true })
    writeFileSync(path.join(dir, 'home', 'settings.json'), JSON.stringify({ model: 'x', permissions: { allow: ['command(git)'], deny: ['command(rm)'] } }))
    const s = await open(one, { mode: 'plan', model: 'gemini-4-carbon', options: { effort: 'low' } })
    const files = path.join(dir, 'files', s.id)
const file = path.join(dir, 'home', 'starts', `${s.summary.threadId}.json`)
    expect(one.windows.command(s.summary.threadId!)).toBe(`agy --conversation ${s.summary.threadId} --model gemini-4-carbon --effort low --mode plan --settings ${file}`)
    // the rules somebody saved are in a file that only this user can read
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ trustedWorkspaces: [dir], permissions: { allow: ['command(git)', `read_file(${files})`], deny: ['command(rm)'] } })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700)
  })

  it('shows what is said there, takes messages and approvals from here, and says what a command gave', async () => {
    const { sparkman, fake } = setup()
    const one = sparkman()
    const s = await open(one)
    s.send('How full is the disk?')
    const a = await ask(s)
    expect(a).toMatchObject({ toolName: 'Bash', input: { command: 'df -h /' }, always: { rules: ['df …'], lasts: 'session' } })
    expect(s.activity.asks).toBe(true)
    s.decide(a.requestId, { behavior: 'allow' })
    await turns(s, 1)
    expect(users(s)).toEqual(['How full is the disk?'])
    expect(answers(s)).toEqual(['The root filesystem is **42% full**: 385 GB of 916 GB used.'])
    expect(results(s)).toMatchObject([{ isError: false, content: expect.stringMatching(/^Filesystem.*42% \/\s*$/s) }])
    expect(await s.context()).toMatchObject({ totalTokens: 12_100, maxTokens: 1_048_576 })
    // nothing went through a process of its own
    expect(one.prompts()).toBe(0)
    // written there
    fake.tui(s.summary.threadId!)!.type('and once more')
    await answer(s, { behavior: 'allow', always: true })
    await turns(s, 2)
    expect(users(s)).toEqual(['How full is the disk?', 'and once more'])
    s.send('a third time')
    await turns(s, 3)
    expect(said(s).filter((e) => e.kind === 'permission_request')).toHaveLength(2)
  })

  it('takes a no, and an answer that was given there', async () => {
    const { sparkman } = setup()
    const s = await open(sparkman())
    s.send('edit the notes')
    expect(await ask(s)).toMatchObject({ toolName: 'Edit', input: { file_path: '/srv/notes.md', old_string: 'replicas: 2', new_string: 'replicas: 3' } })
    await answer(s, { behavior: 'deny' })
    await turns(s, 1)
    expect(results(s)).toMatchObject([{ isError: true, content: 'You didn’t allow this.' }])
    expect(said(s).findLast((e) => e.kind === 'notice')).toMatchObject({ text: expect.stringContaining('Write what it should do instead') })
    s.send('edit the notes, I approve in tmux')
    await turns(s, 2)
    expect(said(s).findLast((e) => e.kind === 'permission_resolved')).toMatchObject({ elsewhere: true })
    expect(answers(s).at(-1)).toContain('[notes.md](/srv/notes.md)')
  })

  it('fills in its questions, with words of one’s own, or skips them', async () => {
    const { sparkman } = setup()
    const s = await open(sparkman())
    s.send('ask me')
    const a = await ask(s)
    expect(a).toMatchObject({ toolName: 'AskUserQuestion', input: { questions: [{ options: [{ label: 'Root' }, { label: 'Data' }] }, { multiSelect: true }] } })
    s.decide(a.requestId, { behavior: 'allow', updatedInput: { answers: { 'Which disk should I check?': 'Data', 'What should I look at?': 'Space, Health, the fans' } } })
    await turns(s, 1)
    expect(answers(s)).toEqual(['You picked Data and Space, Health, the fans.'])
    expect(said(s).filter((e) => e.kind === 'permission_request')).toHaveLength(1)
    s.send('ask me again')
    await answer(s, { behavior: 'deny' })
    await turns(s, 2)
    expect(answers(s).at(-1)).toBe('You picked User Skipped and User Skipped.')
  })

  it('passes on what is written while it works, takes it back, and stops', async () => {
    const { sparkman, fake } = setup()
    const s = await open(sparkman())
    const tui = () => fake.tui(s.summary.threadId!)!
    s.send('a long one')
    await wait(() => expect(users(s)).toHaveLength(1))
    s.send('one more thing')
    s.send('and another')
    await wait(() => expect(tui().screen()).toMatch(/▸ one more thing\n▸ and another/))
    expect(await s.takeBack()).toMatchObject({ text: 'one more thing\n\nand another' })
    expect(tui().screen()).not.toContain('one more thing')
    s.send('never mind')
    await wait(() => expect(tui().screen()).toContain('▸ never mind'))
    await s.interrupt()
    await turns(s, 1)
    expect(said(s).findLast((e) => e.kind === 'turn_end')).toMatchObject({ stopped: true })
    expect(tui().screen()).not.toContain('never mind')
    // both of them come as one message
    s.send('a long one')
    await wait(() => expect(users(s)).toHaveLength(2))
    s.send('edit the notes')
    s.send('thanks')
    await answer(s, { behavior: 'allow' })
    await turns(s, 2)
    expect(users(s)).toEqual(['a long one', 'a long one', 'edit the notes', 'thanks'])
  })

  it('knows its own messages, in whichever order they are written down', async () => {
    const { sparkman, fake } = setup()
    const s = await open(sparkman())
    fake.tui(s.summary.threadId!)!.late = true
    s.send('edit the notes')
    s.send('edit the notes and say thanks')
    await answer(s, { behavior: 'allow' })
    await turns(s, 1)
    expect(users(s).sort()).toEqual(['edit the notes', 'edit the notes and say thanks'])
    expect(said(s).filter((e) => e.kind === 'queued').map((e) => e.kind === 'queued' && e.on)).toEqual([true, false])
  })

  it('changes the mode there, and leaves the model to the window', async () => {
    const { sparkman, fake } = setup()
    const s = await open(sparkman())
    await s.setMode('plan')
    await wait(() => expect(s.summary.mode).toBe('plan'))
    s.send('edit the notes, I approve in tmux')
    await turns(s, 1)
    expect(users(s)).toEqual(['edit the notes, I approve in tmux'])
    await s.setMode('accept-edits')
    s.send('edit the notes')
    await turns(s, 2)
    expect(results(s).at(-1)).toMatchObject({ isError: false })
    await expect(s.setModel('gemini-4-carbon')).rejects.toThrow('/model')
    const tui = fake.tui(s.summary.threadId!)!
    Object.assign(tui, { mode: 'default', model: 'Gemini Carbon', effort: 'medium' })
    await wait(() => expect(s.summary).toMatchObject({ mode: 'default', model: 'gemini-4-carbon', options: { effort: 'medium' } }))
  })

  it('summarizes, and refuses a command that is a list there', async () => {
    const { sparkman } = setup()
    const s = await open(sparkman())
    s.send('/compact')
    await turns(s, 1)
    expect(said(s).findLast((e) => e.kind === 'notice')).toMatchObject({ text: expect.stringContaining('summarized') })
    s.send('/usage')
    await turns(s, 2)
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: '/usage can only be used in tmux notes.' })
    expect((await s.capabilities()).commands.map((c) => c.name)).not.toContain('usage')
  })

  it('never writes over what somebody has begun there', async () => {
    const { sparkman, fake } = setup()
    const s = await open(sparkman())
    fake.tui(s.summary.threadId!)!.paste('half a sent')
    s.send('hello')
    await turns(s, 1)
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('half-written') })
    expect(fake.tui(s.summary.threadId!)!.screen()).toContain('> half a sent')
  })

  it('shows what it can’t place, and what only the window can answer', async () => {
    const { sparkman, fake } = setup()
    const s = await open(sparkman())
    s.send('let the helper look')
    expect(await ask(s)).toMatchObject({ toolName: 'Bash', input: { command: 'uptime' } })
    await answer(s, { behavior: 'allow' })
    await turns(s, 1)
    s.send('something odd')
    const a = await ask(s)
    expect(a).toMatchObject({ onlyThere: true, toolName: 'OnScreen', input: { text: expect.stringContaining('Saved views') } })
    expect(() => s.decide(a.requestId, { behavior: 'allow' })).toThrow('only in its window')
    fake.tui(s.summary.threadId!)!.key('Escape')
    await turns(s, 2)
    expect(open_(s)).toEqual([])
  })

  it('goes on here when it is closed there, and can be opened again', async () => {
    const { sparkman } = setup()
    const one = sparkman()
    const s = await open(one)
    s.send('edit the notes, I approve in tmux, then quit')
    await wait(() => expect(said(s).findLast((e) => e.kind === 'notice')).toMatchObject({ text: expect.stringContaining('was closed in the terminal') }))
    expect(s.summary.transcriptSeq).toBeUndefined()
    s.send('How full is the disk?')
    await answer(s, { behavior: 'allow' })
    await turns(s, 2)
    expect(one.prompts()).toBe(1)
    await one.windows.open(await s.share(), 'notes', dir)
    s.send('edit the notes, I approve in tmux')
    await turns(s, 3)
    expect(one.prompts()).toBe(1)
    expect(users(s)).toHaveLength(3)
  })

  it('notices that the window went on with another conversation', async () => {
    const { sparkman } = setup()
    const one = sparkman()
    const s = await open(one)
    s.send('edit the notes, I approve in tmux, then clear')
    await turns(s, 1)
    // by itself, before a message goes to the wrong one
    await wait(() => expect(said(s).findLast((e) => e.kind === 'notice')).toMatchObject({ text: expect.stringContaining('Another conversation') }))
    expect(one.windows.of(s.summary.threadId)).toBeUndefined()
    s.send('a long one')
    await turns(s, 2)
    expect(one.prompts()).toBe(1)
  })

  it('says so when a message went into a window that had just changed to another conversation', async () => {
    const { sparkman, fake } = setup()
    const one = sparkman()
    const s = await open(one)
    fake.tui(s.summary.threadId!)!.clear()
    s.send('hello')
    await wait(() => expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('Send it again') }))
    expect(said(s).findLast((e) => e.kind === 'notice')).toMatchObject({ text: expect.stringContaining('Another conversation') })
  })

  it('goes on while SparkMan is away, and is caught up with afterwards', async () => {
    const { sparkman, fake } = setup()
    const one = sparkman()
    const s = await open(one)
    s.send('How full is the disk?')
    const a = await ask(s)
    one.stop()
    // still asked, by the same card
    const two = sparkman()
    const t = two.store.get(s.id) as S
    await wait(() => expect(t.activity.asks).toBe(true))
    expect(said(t).filter((e) => e.kind === 'permission_request')).toHaveLength(1)
    expect(t.summary.state).toBe('running')
    t.decide(a.requestId, { behavior: 'allow' })
    await turns(t, 1)
    expect(results(t)).toMatchObject([{ isError: false }])
    two.stop()
    const tui = fake.tui(s.summary.threadId!)!
    tui.type('edit the notes')
    await wait(() => expect(tui.screen()).toContain('Accept this file edit?'))
    tui.key('1')
    await wait(() => expect(tui.screen()).toContain('for shortcuts'))
    const three = sparkman()
    const u = three.store.get(s.id) as S
    await wait(() => expect(answers(u).at(-1)).toContain('three replicas'))
    expect(users(u)).toEqual(['How full is the disk?', 'edit the notes'])
    await turns(u, 2)
    three.stop()
    tui.type('edit the notes')
    await wait(() => expect(tui.screen()).toContain('Accept this file edit?'))
    tui.key('1')
    await wait(() => expect(tui.screen()).toContain('for shortcuts'))
    tui.over = true
    // the window is gone by now
    const four = sparkman()
    const v = four.store.get(s.id) as S
    await wait(() => expect(users(v)).toHaveLength(3))
    expect(v.summary.state).toBe('idle')
    v.send('ask me')
    const q = await ask(v)
    expect(users(v)).toEqual(['How full is the disk?', 'edit the notes', 'edit the notes', 'ask me'])
    expect(q.toolName).toBe('AskUserQuestion')
    expect(four.prompts()).toBe(1)
  })

  it('isn’t opened while it is at work, and starts there through the API', async () => {
    const { sparkman } = setup()
    const one = sparkman()
    const busy = one.store.create() as S
    busy.send('a long one')
    await expect(busy.share()).rejects.toThrow('at work')
    const app = createApp({ store: new SessionStore({ dir: path.join(dir, 'c'), defaultCwd: dir }), antigravity: { store: one.store, models: async () => [], plans: async () => [], windows: one.windows }, allowedUsers: [], allowedHosts: [], defaultCwd: dir, fake: true } as unknown as Parameters<typeof createApp>[0])
    const call = async (url: string, body: unknown) => {
      const res = await app.request(`http://localhost/api/antigravity${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } })
      return { status: res.status, body: (await res.json()) as SessionSummary & { error?: string } }
    }
    const made = await call('/sessions', { cwd: dir, tmux: { name: 'my notes' } })
    expect(made).toMatchObject({ status: 201, body: { title: 'my notes', window: { session: 'my-notes' } } })
    expect((await call(`/sessions/${busy.id}/window`, {})).status).toBe(409)
  })
})

describe('what its screen says', () => {
  const rule = '─'.repeat(80)
  const box = (above: string[], draft: string, foot: string) => [...above, rule, `> ${draft}`.trimEnd(), rule, foot].join('\n')

  it('tells a quiet box from one at work, and a list below it', () => {
    expect(readAgyScreen(box(['  ok'], '', '? for shortcuts'.padEnd(60) + 'plan · Gemini Neon · low'))).toEqual({ kind: 'box', draft: '', working: false, interrupted: false, settings: { mode: 'plan', model: 'Gemini Neon', effort: 'low' } })
    expect(readAgyScreen(box(['⣽ Generating...', '▸ later (alt+m to send immediately)'], 'half', 'esc to cancel'.padEnd(60) + 'Gemini Neon · low'))).toMatchObject({ kind: 'box', draft: 'half', working: true, settings: { mode: 'default' } })
    expect(readAgyScreen(box(['  ⎿  Interrupted · What should Antigravity CLI do instead?'], '', '? for shortcuts'))).toMatchObject({ interrupted: true, settings: { mode: 'default', model: null } })
    expect(readAgyScreen(box([], 'Plan mode: research & plan only (shift+tab to cycle)', '? for shortcuts'.padEnd(74) + 'plan'))).toMatchObject({ draft: '', settings: { mode: 'plan', model: null } })
    expect(readAgyScreen(`${box([], '/', '> /add-dir   Add a directory')}\n  ↑/↓ Navigate · enter Select\nesc to cancel`).kind).toBe('other')
  })

  it('reads what is asked, in a narrow window too', () => {
    const s = readAgyScreen(['> do it', 'File access', '─'.repeat(40), 'Read:', '/srv/notes/', 'plan.md', 'Reason: outside workspace', '', 'Allow access to this file?', '> 1. Yes, allow access', '  2. Yes, and always allow', '     non-workspace access', '  3. No, deny access', '', '  ↑/↓ Navigate', '', 'esc to cancel    ⚑ 1 needs you · alt+[ agents'].join('\n'))
    expect(s).toMatchObject({ kind: 'ask', text: 'Read:\n/srv/notes/\nplan.md\nReason: outside workspace\nAllow access to this file?', options: [{ key: '1' }, { key: '2', label: 'Yes, and always allow non-workspace access' }, { key: '3' }] })
    expect(s.settings).toBeUndefined()
  })

  it('knows which options were picked on the card', () => {
    const q = listOf({ toolCallId: 'x', rawInput: { questions: [{ question: 'Size?', options: ['S', 'S, long', 'M'], is_multi_select: true }, { question: 'Size?', options: ['A'] }] } })
    expect(q.map((x) => x.question)).toEqual(['Size?', 'Size? (2)'])
    expect(picks(q, { 'Size?': 'S, long, M, or none', 'Size? (2)': 'B' })).toEqual([{ options: [1, 2], words: 'or none' }, { options: [], words: 'B' }])
  })
})
