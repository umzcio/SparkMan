// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionSummary } from '../../src/host-sessions/protocol.ts'
import { reopenIn } from '../host-sessions/restarts.ts'
import { answer, answers, ask, createFakeHost, notices, said, turns, users, wait } from './fake-sparkman.ts'
import { readKimiScreen } from './screen.ts'
import type { KimiSession } from './session.ts'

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

async function setup(body: object = {}) {
  made = createFakeHost(dir)
  const one = made.sparkman()
  const s = one.store.create(body) as KimiSession
  await one.windows.open(await s.share(), 'notes', dir)
  const tui = made.tmux.tui(s.summary.threadId!)!
  /** what the server was asked to do in a conversation, from now on */
  const from = one.seen.length
  const asked = () => one.seen.slice(from).filter((x) => x.at.startsWith('/sessions/') && x.method !== 'GET').map((x) => x.at.replace(/session_[\w-]+/, '…'))
  return { ...made, ...one, s, tui, asked }
}
const PLAIN = { mode: 'yolo' as const }

describe('a Kimi session in tmux', () => {
  it('closes and opens again in the same window, with what stood half-written in its box', async () => {
    const { s, windows, tmux } = await setup()
    const tui = () => tmux.tui(s.summary.threadId!)!
    const was = tui()
    const before = windows.of(s.summary.threadId)
    tui().paste('half a thought')
    await reopenIn(windows, s, async () => windows.open(await s.share(), 'other', dir))
    expect(windows.of(s.summary.threadId)).toEqual(before)
    expect(tui()).not.toBe(was)
    expect(tui().screen()).toContain('half a thought')
    expect(notices(s)).toContain('Kimi starts anew in its window.')
    // it is the window that goes on with it
    tui().key('C-u')
    s.send('How full is the disk?')
    await wait(() => expect(tui().screen()).toContain('How full is the disk?'))
    expect(s.windowed).toBe(true)
  })

  it('stays open with several half-written lines, which can’t be read back', async () => {
    const { s, windows, tmux } = await setup()
    const tui = () => tmux.tui(s.summary.threadId!)!
    const was = tui()
    tui().paste('one\ntwo')
    await expect(reopenIn(windows, s, async () => windows.open(await s.share(), 'other', dir))).rejects.toThrow('half-written message')
    expect(tui()).toBe(was)
  })

  it('is started with its conversation and its settings, and shows what is said there', async () => {
    const { s, tui, windows, asked } = await setup({ model: 'kimi-code/k3', options: { effort: 'high' } })
    expect(windows.command(s.summary.threadId!)).toBe(`KIMI_CODE_TRUST_WORKSPACE=1 kimi -S ${s.summary.threadId} -m kimi-code/k3`)
    s.send('How full is the disk?')
    expect(await ask(s)).toMatchObject({ toolName: 'Bash', input: { command: 'df -h /' } })
    expect(s.activity).toMatchObject({ asks: true, since: expect.any(Number) as number })
    await answer(s, { behavior: 'allow', forSession: true })
    await turns(s, 1)
    expect(answers(s)).toEqual(['The root filesystem is **42% full**: 385 GB of 916 GB used.'])
    tui.type('and once more')
    await turns(s, 2)
    expect(users(s)).toEqual(['How full is the disk?', 'and once more'])
    expect(await s.context()).toMatchObject({ maxTokens: 262_144, totalTokens: expect.any(Number) as number })
    // the server keeps out of it
    expect(asked()).toEqual([])
  })

  it('takes a no, answers, and what was answered there', async () => {
    const { s, tui } = await setup()
    s.send('edit the notes')
    await answer(s, { behavior: 'deny' })
    await turns(s, 1)
    expect(answers(s)).toEqual(['Okay, I left the file as it was.'])
    s.send('ask me')
    await answer(s, { behavior: 'allow', updatedInput: { answers: { 'Which disk should I check?': 'Data', 'What should I look at?': 'Space, Health, the fans' } } })
    await turns(s, 2)
    expect(answers(s).at(-1)).toBe('You picked Data and Space, Health, the fans.')
    s.send('ask me')
    await answer(s, { behavior: 'deny' })
    await turns(s, 3)
    expect(answers(s).at(-1)).toBe('Okay, I’ll pick for you.')
    s.send('edit the notes')
    await ask(s)
    tui.key('1')
    await turns(s, 4)
    expect(said(s).findLast((e) => e.kind === 'permission_resolved')).toMatchObject({ behavior: 'allow', elsewhere: true })
  })

  it('goes ahead with its plan the way somebody picked', async () => {
    const { s } = await setup({ mode: 'plan' })
    s.send('two ways to free the disk')
    await answer(s, { behavior: 'allow', mode: 'yolo', choice: 'Clear the cache and old logs' })
    await turns(s, 1)
    expect(answers(s)).toEqual(['I go ahead with “Clear the cache and old logs”.'])
    await wait(() => expect(s.summary.mode).toBe('yolo'))
  })

  it('passes on what is written while it works, takes it back, and stops', async () => {
    const { s, tui } = await setup(PLAIN)
    s.send('a long one')
    await wait(() => expect(tui.screen()).toContain('Working for'))
    s.send('one more thing')
    s.send('and another')
    await wait(() => expect(tui.screen()).toMatch(/❯ one more thing\n\s*❯ and another/))
    expect(await s.takeBack()).toMatchObject({ text: 'one more thing\n\nand another' })
    expect(tui.screen()).not.toContain('one more thing')
    s.send('never mind')
    await wait(() => expect(tui.screen()).toContain('❯ never mind'))
    await s.interrupt()
    await turns(s, 1)
    expect(said(s).findLast((e) => e.kind === 'turn_end')).toMatchObject({ stopped: true })
    expect(tui.screen()).not.toContain('never mind')
    s.send('a long one')
    await wait(() => expect(users(s)).toHaveLength(2))
    s.send('thanks, no long words')
    await turns(s, 3)
    expect(users(s)).toEqual(['a long one', 'a long one', 'thanks, no long words'])
    expect(said(s).filter((e) => e.kind === 'queued').map((e) => e.kind === 'queued' && e.on)).toEqual([true, true, false, false, true, false, true, false])
  })

  it('changes the mode, the model and its level there, and follows what is changed there', async () => {
    const { s, tui } = await setup()
    for (const mode of ['yolo', 'plan', 'auto', 'manual'] as const) {
      await s.setMode(mode)
      await wait(() => expect(s.summary.mode).toBe(mode))
    }
    await s.setModel('kimi-code/k3')
    await wait(() => expect(s.summary).toMatchObject({ model: 'kimi-code/k3', options: { effort: 'high' } }))
    await s.setEffort('max')
    await wait(() => expect(s.summary.options.effort).toBe('max'))
    await s.setModel('kimi-code/k2-quick')
    await wait(() => expect(s.summary.model).toBe('kimi-code/k2-quick'))
    tui.talk.set({ model: 'kimi-code/k3-swift', permission_mode: 'yolo' })
    await wait(() => expect(s.summary).toMatchObject({ model: 'kimi-code/k3-swift', mode: 'yolo' }))
  })

  it('knows its commands there, and refuses one that is a list', async () => {
    const { s } = await setup(PLAIN)
    s.send('/goal')
    await turns(s, 1)
    s.send('/compact')
    await turns(s, 2)
    expect(notices(s)).toContain('The conversation was summarized to make room.')
    s.send('/tidy-notes in here')
    await turns(s, 3)
    expect(users(s)).toEqual(['/goal', '/compact', '/tidy-notes in here'])
    s.send('/model')
    await turns(s, 4)
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: '/model can only be used in tmux notes.' })
    s.send('/goal a long tidy-up')
    await wait(() => expect(answers(s)).toHaveLength(2))
    s.send('/goal clear')
    await wait(() => expect(notices(s).at(-1)).toBe('The goal is dropped.'))
    await wait(() => expect(s.summary.state).toBe('idle'))
  })

  it('never writes over what somebody has begun there, and shows what it can’t place', async () => {
    const { s, tui } = await setup(PLAIN)
    tui.paste('half a sent')
    s.send('hello')
    await turns(s, 1)
    expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('half-written') as string })
    expect(tui.screen()).toContain('> half a sent')
    tui.key('C-u')
    s.send('a long one')
    await wait(() => expect(tui.screen()).toContain('Working for'))
    tui.talk.working = false
    Object.assign(tui, { list: { kind: 'odd' } })
    const a = await ask(s)
    expect(a).toMatchObject({ onlyThere: true, toolName: 'OnScreen', input: { text: expect.stringContaining('Saved views') as string } })
    expect(() => s.decide(a.requestId, { behavior: 'allow' })).toThrow('only in its window')
    tui.key('Escape')
    await wait(() => expect(s.activity.asks).toBe(false))
  })

  it('goes on here when it is closed there, and can be opened again', async () => {
    const { s, tui, windows, tmux, asked } = await setup(PLAIN)
    s.send('a long one')
    await turns(s, 1)
    tui.type('/exit')
    await wait(() => expect(notices(s).at(-1)).toContain('was closed in the terminal'))
    s.send('How full is the disk?')
    await turns(s, 2)
    expect(asked().filter((x) => x.includes('/prompts/'))).toHaveLength(1)
    await windows.open(await s.share(), 'notes', dir)
    s.send('a long one again')
    await turns(s, 3)
    expect(asked().filter((x) => x.includes('/prompts/'))).toHaveLength(1)
    expect(users(s)).toHaveLength(3)
    expect(tmux.tui(s.summary.threadId!)!.screen()).toContain('❯ a long one again')
  })

  it('notices that the window went on with another conversation, also right after a message', async () => {
    const { s, tui, windows } = await setup(PLAIN)
    s.send('a long one')
    await turns(s, 1)
    tui.type('/new')
    s.send('hello')
    await wait(() => expect(said(s).findLast((e) => e.kind === 'error')).toMatchObject({ message: expect.stringContaining('Send it again') as string }))
    expect(notices(s).at(-1)).toContain('Another conversation')
    expect(windows.of(s.summary.threadId)).toBeUndefined()
    s.send('a long one')
    await wait(() => expect(answers(s)).toHaveLength(2))
  })

  it('goes on while SparkMan is away, and is caught up with afterwards', async () => {
    const { s, tui, stop, sparkman, tmux } = await setup()
    s.send('How full is the disk?')
    const a = await ask(s)
    stop()
    // still asked, by the same card
    const two = sparkman()
    const t = two.store.get(s.id) as KimiSession
    await wait(() => expect(t.activity.asks).toBe(true))
    expect(said(t).filter((e) => e.kind === 'permission_request')).toHaveLength(1)
    expect(t.summary.state).toBe('running')
    t.decide(a.requestId, { behavior: 'allow' })
    await turns(t, 1)
    two.stop()
    const by = async (words: string) => {
      tui.type(words)
      await wait(() => expect(tui.screen()).toContain('Apply these edits?'))
      tui.key('1')
      await wait(() => expect(tui.talk.working).toBe(false))
    }
    await by('edit the notes')
    const three = sparkman()
    const u = three.store.get(s.id) as KimiSession
    await wait(() => expect(users(u)).toEqual(['How full is the disk?', 'edit the notes']))
    await turns(u, 2)
    three.stop()
    await by('edit them')
    tui.quit()
    // the window is gone by now
    const v = sparkman().store.get(s.id) as KimiSession
    await wait(() => expect(users(v)).toHaveLength(3))
    expect(v.summary.state).toBe('idle')
    v.send('ask me')
    await ask(v)
    expect(users(v)).toEqual(['How full is the disk?', 'edit the notes', 'edit them', 'ask me'])
    expect(tmux.tui(s.summary.threadId!)).toBeUndefined()
  })

  it('isn’t opened while it is at work, and starts there through the API', async () => {
    const { store, call } = await setup()
    const busy = store.create(PLAIN) as KimiSession
    busy.send('a long one')
    await expect(busy.share()).rejects.toThrow('at work')
    expect(await call<SessionSummary>('/sessions', { cwd: dir, model: 'kimi-code/k3', tmux: { name: 'my notes' } })).toMatchObject({ status: 201, body: { title: 'my notes', window: { session: 'my-notes' } } })
    expect((await call(`/sessions/${busy.id}/window`, {})).status).toBe(409)
  })
})

describe('what its screen says', () => {
  const rule = ` ${'─'.repeat(80)}`
  const box = (draft: string, status = ' K3 thinking: high  …/notes', above: string[] = []) => [' ● Done.', ...above, ` ╭${'─'.repeat(78)}╮`, ` │ > ${draft.padEnd(75)}│`, ` ╰${'─'.repeat(78)}╯`, status, '                context: 1% (1.2k/256k)'].join('\n')

  it('its message box: quiet, at work, and with messages that wait', () => {
    expect(readKimiScreen(box(''))).toEqual({ kind: 'box', draft: '', working: false, queued: 0, settings: { asksBy: 'manual', mode: 'manual' } })
    expect(readKimiScreen(box('half a', ' Ask When Needed plan  K3 thinking: high', ['  ⠦ Working for 2s', rule, '   ❯ one', '   ❯ two', '   ↑ to edit · ctrl-s to steer immediately']))).toMatchObject({ draft: 'half a', working: true, queued: 2, settings: { asksBy: 'yolo', mode: 'plan' } })
    // what can follow a command isn't written there
    expect(readKimiScreen(box('/compact  <instruction>'))).toMatchObject({ draft: '/compact' })
  })

  it('what it asks, and its lists', () => {
    const panel = (...lines: string[]) => [' ● I look.', rule, ...lines, rule, ' K3 thinking: high'].join('\n')
    expect(readKimiScreen(panel('  ▶ Run this command?', '  $ df -h', '', '  ▶ 1. Approve once', '    2. Approve for this session', '    3. Reject', '', '  ↑/↓ select · 1/2/3 choose · ↵ confirm'))).toMatchObject({ kind: 'ask', text: 'Run this command?\n$ df -h', options: [{ key: '1', label: 'Approve once' }, { key: '2' }, { key: '3', label: 'Reject' }] })
    expect(readKimiScreen(panel('  question', '  (✓) Disk   Look   Submit ', '  ? What?', '   [✓] Space', '   [ ] Other', '   ↑↓ select  1-2 / ↵ toggle  esc cancel'))).toMatchObject({ kind: 'ask', options: [{ key: '1', checked: true }, { key: '2', checked: false }], question: { done: [true, false], review: false } })
    expect(readKimiScreen(panel('  Select permission mode', '     Always Ask ← current', '   ❯ Ask When Needed'))).toMatchObject({ kind: 'modes', at: 'Ask When Needed' })
    expect(readKimiScreen(panel('  Select a model', '   ❯ K3  Kimi ← current', '', '  Thinking', '  Low  [ High ]  Max'))).toMatchObject({ kind: 'models', at: expect.stringMatching(/^K3/) as string, levels: ['Low', 'High', 'Max'], level: 'High' })
    expect(readKimiScreen(panel('  Something new'))).toMatchObject({ kind: 'other' })
  })
})
