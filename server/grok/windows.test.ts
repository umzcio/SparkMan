// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ImageAttachment } from '../../src/host-sessions/protocol.ts'
import { reopenIn } from '../host-sessions/restarts.ts'
import { answer, answers, ask, createFakeHost, notices, said, turns, users, wait } from './fake-sparkman.ts'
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

type Host = ReturnType<ReturnType<typeof createFakeHost>['sparkman']>
function setup() {
  made = createFakeHost(dir)
  return { ...made, one: made.sparkman() }
}
async function open(one: Host, body: Record<string, unknown> = {}) {
  const s = one.store.create({ cwd: dir, ...body }) as GrokSession
  await one.windows.open(await s.share(), 'notes', dir)
  await wait(() => expect(one.windows.of(s.summary.threadId)?.session).toBe('notes'))
  return s
}
const allow = { behavior: 'allow' } as const
const results = (s: GrokSession) => said(s).flatMap((e) => (e.kind === 'tool_result' ? [e] : []))
const errors = (s: GrokSession) => said(s).flatMap((e) => (e.kind === 'error' ? [e.message] : []))

describe('a Grok session in tmux', () => {
  it('closes and opens again in the same window, with what stood half-written in its box', async () => {
    const { one, tmux } = setup()
    const { windows } = one
    const s = await open(one)
    const tui = () => tmux.tui(s.summary.threadId!)!
    const was = tui()
    const before = windows.of(s.summary.threadId)
    tui().paste('half a thought')
    await reopenIn(windows, s, async () => windows.open(await s.share(), 'other', dir))
    expect(windows.of(s.summary.threadId)).toEqual(before)
    expect(tui()).not.toBe(was)
    expect(tui().screen()).toContain('half a thought')
    expect(notices(s)).toContain('Grok starts anew in its window.')
    // it is the window that goes on with it
    tui().key('C-u')
    s.send('How full is the disk?')
    await wait(() => expect(tui().screen()).toContain('How full is the disk?'))
    expect(s.windowed).toBe(true)
  })

  it('stays open with several half-written lines, which can’t be read back', async () => {
    const { one, tmux } = setup()
    const { windows } = one
    const s = await open(one)
    const tui = () => tmux.tui(s.summary.threadId!)!
    const was = tui()
    tui().paste('one\ntwo')
    await expect(reopenIn(windows, s, async () => windows.open(await s.share(), 'other', dir))).rejects.toThrow('half-written message')
    expect(tui()).toBe(was)
  })

  it('is started with its conversation and its mode, and with nothing that Grok would keep for all others', async () => {
    const { one, records } = setup()
    const s = await open(one, { mode: 'plan', model: 'grok-5-fast', options: { effort: 'low' } })
    expect(one.windows.command(s.summary.threadId!)).toBe(`grok -r ${s.summary.threadId} --permission-mode plan`)
    expect(records.of(s.summary.threadId!)).toMatchObject({ model: 'grok-5-fast', effort: 'low' })
  })

  it('shows what is said there, and takes messages and approvals from both sides', async () => {
    const { one, tmux } = setup()
    const s = await open(one)
    s.send('How full is the disk?')
    expect(await ask(s)).toMatchObject({ toolName: 'Bash', input: { command: 'df -h /' } })
    expect(s.activity.asks).toBe(true)
    await answer(s, allow)
    await turns(s, 1)
    expect(answers(s)).toEqual(['The root filesystem is **42% full**: 385 GB of 916 GB used.'])
    expect(results(s)).toMatchObject([{ isError: false, content: expect.stringContaining('42% /') }])
    tmux.tui(s.summary.threadId!)!.type('and once more')
    await answer(s, allow)
    await turns(s, 2)
    s.send('a third time, I approve in tmux')
    await turns(s, 3)
    expect(said(s).findLast((e) => e.kind === 'permission_resolved')).toMatchObject({ elsewhere: true })
    expect(users(s)).toEqual(['How full is the disk?', 'and once more', 'a third time, I approve in tmux'])
  })

  it('takes a no, and allows edits for the rest of the session', async () => {
    const { one } = setup()
    const s = await open(one)
    s.send('edit the notes')
    expect(await ask(s)).toMatchObject({ toolName: 'Edit', always: { edits: true, within: dir } })
    await answer(s, { behavior: 'deny' })
    await turns(s, 1)
    expect(results(s)).toMatchObject([{ isError: true }])
    s.send('edit the notes')
    await answer(s, { ...allow, always: true })
    await turns(s, 2)
    s.send('edit them again')
    await turns(s, 3)
    expect(said(s).filter((e) => e.kind === 'permission_request')).toHaveLength(2)
  })

  it('fills in its questions, or skips them', async () => {
    const { one } = setup()
    const s = await open(one)
    s.send('ask me')
    expect(await ask(s)).toMatchObject({ toolName: 'AskUserQuestion' })
    await answer(s, { ...allow, updatedInput: { answers: { 'Which disk should I check?': 'Data', 'What should I look at?': 'Space, Health, the fans' } } })
    await turns(s, 1)
    expect(answers(s)).toEqual(['You picked Data, then Space and Health and the fans.'])
    s.send('ask me again')
    await answer(s, { behavior: 'deny' })
    await turns(s, 2)
    expect(answers(s).at(-1)).toBe('Okay, I’ll pick for you.')
  })

  it('changes its plan there, and goes ahead in the mode somebody picked', async () => {
    const { one, tmux } = setup()
    const s = await open(one, { mode: 'plan' })
    s.send('check the disk')
    expect(await ask(s)).toMatchObject({ toolName: 'ExitPlanMode', input: { plan: expect.stringContaining('# Check the disk') } })
    await answer(s, { behavior: 'deny', message: 'Look at the speed, too' })
    await wait(() => expect(tmux.tui(s.summary.threadId!)!.talk.c.turns).toHaveLength(2))
    await answer(s, { ...allow, mode: 'auto-review' })
    await wait(() => expect(answers(s).at(-1)).toContain('Here we go'))
    await wait(() => expect(tmux.tui(s.summary.threadId!)!.mode).toBe('auto-review'))
    await wait(() => expect(s.summary).toMatchObject({ mode: 'auto-review', state: 'idle' }))
  })

  it('passes on what is written while it works, takes it back, and stops', async () => {
    const { one, tmux } = setup()
    const s = await open(one)
    const tui = tmux.tui(s.summary.threadId!)!
    s.send('a long one')
    await wait(() => expect(users(s)).toHaveLength(1))
    s.send('one more thing')
    await wait(() => expect(tui.queue).toEqual(['one more thing']))
    expect(await s.takeBack()).toMatchObject({ text: 'one more thing' })
    expect(tui.queue).toEqual([])
    s.send('never mind')
    await wait(() => expect(tui.queue).toEqual(['never mind']))
    await s.interrupt()
    await turns(s, 1)
    expect(said(s).findLast((e) => e.kind === 'turn_end')).toMatchObject({ stopped: true })
    expect(users(s)).toEqual(['a long one'])
    s.send('a long one')
    await wait(() => expect(users(s)).toHaveLength(2))
    s.send('edit the notes')
    await answer(s, allow)
    await turns(s, 3)
    expect(users(s)).toEqual(['a long one', 'a long one', 'edit the notes'])
  })

  it('changes the mode there, notices one that somebody else changed, and leaves the model to the window', async () => {
    const { one, tmux } = setup()
    const s = await open(one)
    const tui = tmux.tui(s.summary.threadId!)!
    for (const mode of ['plan', 'ask', 'auto-review', 'always-approve', 'default'] as const) {
      await s.setMode(mode)
      await wait(() => expect(tui.mode).toBe(mode))
      expect(s.summary.mode).toBe(mode)
    }
    tui.type('/auto-review')
    await wait(() => expect(s.summary.mode).toBe('auto-review'))
    await expect(s.setModel('composer-3')).rejects.toThrow('/model')
  })

  it('pastes a picture so that Grok sees it', async () => {
    const { one, records } = setup()
    const s = await open(one, { mode: 'auto-review' })
    const file = path.join(dir, 'files', s.id, 'disk.png')
    s.send('How full is this?', [{ mediaType: 'image/png', data: 'AA==' } as ImageAttachment], { pictures: [file], files: [] })
    await turns(s, 1)
    expect(records.of(s.summary.threadId!)!.turns[0]).toMatchObject({ images: 1 })
    expect(users(s)).toEqual(['How full is this?'])
  })

  it('summarizes, refuses a command that is a list there, and never writes over what somebody has begun', async () => {
    const { one, tmux } = setup()
    const s = await open(one)
    s.send('/compact')
    await wait(() => expect(notices(s).at(-1)).toContain('summarized'))
    s.send('/usage')
    await wait(() => expect(errors(s)).toEqual(['/usage can only be used in tmux notes.']))
    tmux.tui(s.summary.threadId!)!.paste('half a sent')
    s.send('hello')
    await wait(() => expect(errors(s).at(-1)).toContain('half-written'))
    expect(tmux.tui(s.summary.threadId!)!.screen()).toContain('❯ half a sent')
  })

  it('shows what only the window can answer', async () => {
    const { one, tmux } = setup()
    const s = await open(one)
    s.send('odd')
    const a = await ask(s)
    expect(a).toMatchObject({ onlyThere: true, toolName: 'OnScreen', input: { text: expect.stringContaining('Saved views') } })
    expect(() => s.decide(a.requestId, allow)).toThrow('only in its window')
    tmux.tui(s.summary.threadId!)!.key('Escape')
    await wait(() => expect(s.activity.asks).toBeFalsy())
  })

  it('goes on here when it is closed there', async () => {
    const { one } = setup()
    const s = await open(one)
    s.send('How full is the disk? I approve in tmux, then quit')
    await wait(() => expect(notices(s).at(-1)).toContain('was closed in the terminal'))
    s.send('and now?')
    await answer(s, allow)
    await turns(s, 2)
    expect(users(s)).toHaveLength(2)
    expect(answers(s)).toHaveLength(2)
  })

  it('stays there when the window goes on with another one, until that is closed', async () => {
    const { one, tmux } = setup()
    const s = await open(one)
    const tui = tmux.tui(s.summary.threadId!)!
    s.send('How full is the disk? I approve in tmux, then new')
    await wait(() => expect(notices(s).at(-1)).toMatch(/Another conversation/))
    s.send('and now?')
    await wait(() => expect(errors(s)).toHaveLength(1))
    tui.quit()
    s.send('and now?')
    await answer(s, allow)
    await wait(() => expect(answers(s)).toHaveLength(2))
  })

  it('goes on while SparkMan is away, and is caught up with afterwards', async () => {
    const { one, sparkman, tmux } = setup()
    const s = await open(one)
    s.send('How full is the disk?')
    const a = await ask(s)
    one.stop()
    const two = sparkman()
    const t = two.store.get(s.id) as GrokSession
    // still asked, by the same card
    await wait(() => expect(t.activity.asks).toBe(true))
    expect(said(t).filter((e) => e.kind === 'permission_request')).toHaveLength(1)
    t.decide(a.requestId, allow)
    await turns(t, 1)
    two.stop()
    const tui = tmux.tui(s.summary.threadId!)!
    tui.type('edit the notes, I approve in tmux')
    await wait(() => expect(tui.talk.c.turns.at(-1)).toMatchObject({ text: expect.stringContaining('edit'), over: { cancelled: false } }))
    const three = sparkman()
    const u = three.store.get(s.id) as GrokSession
    await wait(() => expect(answers(u).at(-1)).toContain('three replicas'))
    expect(users(u)).toHaveLength(2)
    three.stop()
    tui.type('edit the notes, I approve in tmux')
    await wait(() => expect(tui.talk.c.turns).toHaveLength(3))
    await wait(() => expect(tui.talk.busy).toBe(false))
    tui.quit()
    // the window is gone by now
    const four = sparkman()
    const v = four.store.get(s.id) as GrokSession
    await wait(() => expect(users(v)).toHaveLength(3))
    expect(v.summary.state).toBe('idle')
    v.send('ask me')
    expect((await ask(v)).toolName).toBe('AskUserQuestion')
    expect(users(v)).toHaveLength(4)
  })
})
