// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, SessionSummary } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { reopenIn } from '../host-sessions/restarts.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { createFakeOmp, FAKE_MODELS } from './fake-omp.ts'
import { createFakeOmpTmux, type FakeOmpWindow } from './fake-window.ts'
import { toOption } from './models.ts'
import { OmpSession } from './session.ts'
import type { OmpFrame } from './types.ts'
import { OmpWindows } from './windows.ts'

let dir: string
const ends: (() => void)[] = []
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sm-omp-'))
})
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end()
  rmSync(dir, { recursive: true, force: true })
})

/** One tmux with its windows, and as many SparkMans in a row as somebody wants. */
function setup() {
  const terminal = new Map<string, FakeOmpWindow>()
  const inWindow: OmpFrame[] = []
  const home = path.join(dir, 'omp')
  const { tmux, found, program, end } = createFakeOmpTmux(createFakeOmp({ delayMs: 2, home, seen: (f) => inWindow.push(f) }).start, (id, w) => terminal.set(id, w))
  ends.push(() => terminal.forEach((w) => w.quit()))
  const sparkman = () => {
    const own: OmpFrame[] = []
    const host = createFakeOmp({ home, seen: (f) => own.push(f) })
    const windows = new OmpWindows({ dir: path.join(dir, 'w'), bin: '/opt/omp', env: { PATH: '/bin' }, bridge: '/srv/bridge.ts', tmux, found, program, end, freshMs: 0, tickMs: 5 })
    host.windows = windows
    const store = new SessionStore({ dir, defaultCwd: dir, defaultMode: 'ask', allowBypass: true, factory: (summary, events, hooks) => new OmpSession(summary, events, { ...hooks, host, allowBypass: true, filesDir: path.join(dir, 'files') }) })
    windows.follow = async (id) => {
      if (store.has(id)) await (store.get(id) as OmpSession).follow()
    }
    const quit = [windows.watch(20), () => store.closeAll()]
    const stop = () => quit.splice(0).forEach((fn) => fn())
    ends.push(stop)
    return { store, own, windows, stop }
  }
  return { sparkman, terminal, inWindow }
}

const said = (s: { allEvents: () => { event: AgentEvent }[] }) => s.allEvents().map((e) => e.event)
const users = (s: Parameters<typeof said>[0]) => said(s).flatMap((e) => (e.kind === 'user' ? [e.text] : []))
const ends_ = (s: Parameters<typeof said>[0]) => said(s).filter((e) => e.kind === 'turn_end').length
const ask = (s: Parameters<typeof said>[0]) => vi.waitFor(() => {
  const all = said(s)
  const open = all.findLast((e) => e.kind === 'permission_request' && !all.some((r) => r.kind === 'permission_resolved' && r.requestId === e.requestId))
  if (open?.kind !== 'permission_request') throw new Error('nothing is asked')
  return open
})
const turns = (s: Parameters<typeof said>[0], n: number) => vi.waitFor(() => expect(ends_(s)).toBe(n), 3000)

async function open(one: ReturnType<ReturnType<typeof setup>['sparkman']>, body = {}) {
  const s = one.store.create({ cwd: dir, ...body }) as OmpSession
  await one.windows.open(await s.share(), 'work', dir)
  return s
}

describe('omp in a tmux window', () => {
  it('writes down how omp is started, for this user only and without the environment of the terminal', async () => {
    const { sparkman } = setup()
    const s = await open(sparkman(), { options: { effort: 'high' } })
    const file = path.join(dir, 'w', `${s.id}.sh`)
    const script = readFileSync(file, 'utf8')
    expect(script).toContain('exec env -i ')
    expect(script).toContain(`/opt/omp -e /srv/bridge.ts --no-title --model sparkman/gpt-oss-120b --thinking high --session-id ${s.id}`)
    expect(statSync(file).mode & 0o777).toBe(0o700)
    expect(statSync(path.join(dir, 'w')).mode & 0o777).toBe(0o700)
    expect(statSync(path.join(dir, 'w', `${s.id}.sock`)).mode & 0o777).toBe(0o600)
  })

  it('closes and opens again in the same window, with what stood half-written in its box', async () => {
    const { sparkman, terminal } = setup()
    const one = sparkman()
    const s = await open(one)
    const before = one.windows.of(s.id)
    const was = terminal.get(s.id)!
    was.draft('one\ntwo')
    await expect(reopenIn(one.windows, s, async () => one.windows.open(await s.share(), 'other', dir))).rejects.toThrow('half-written message')
    was.draft('half a thought')
    const paste = vi.spyOn(one.windows as unknown as { tmux: (args: string[]) => Promise<string> }, 'tmux')
    await reopenIn(one.windows, s, async () => {
      const window = await one.windows.open(await s.share(), 'other', dir)
      // omp remembers it
      terminal.get(s.id)!.draft('half a thought')
      return window
    })
    expect(paste.mock.calls.filter(([args]) => args[0] === 'paste-buffer')).toEqual([])
    expect(one.windows.of(s.id)).toEqual(before)
    expect(terminal.get(s.id)).not.toBe(was)
    expect(said(s).flatMap((e) => (e.kind === 'notice' ? [e.text] : []))).toContain('omp starts anew in its window.')
    s.send('check the disk')
    await ask(s)
    expect(s.activity.asks).toBe(true)
    expect(s.windowed).toBe(true)
  })

  it('shows once what is written on either side, and who allowed it', async () => {
    const { sparkman, terminal } = setup()
    const one = sparkman()
    const s = await open(one)
    s.send('check the disk')
    const a = await ask(s)
    expect(a.toolName).toBe('Bash')
    s.decide(a.requestId, { behavior: 'allow' })
    await turns(s, 1)
    terminal.get(s.id)!.type('and again')
    await ask(s)
    terminal.get(s.id)!.approve()
    await turns(s, 2)
    expect(users(s)).toEqual(['check the disk', 'and again'])
    expect(said(s).filter((e) => e.kind === 'permission_resolved').map((e) => [e.behavior, e.elsewhere])).toEqual([['allow', undefined], ['allow', true]])
    expect(said(s).filter((e) => e.kind === 'tool_result')).toHaveLength(2)
    expect(s.summary.state).toBe('idle')
    // all of it was done by the omp in the window
    expect(one.own).toEqual([])
  })

  it('passes a message on when omp is about to read it, and gives it back before that', async () => {
    const { sparkman, inWindow } = setup()
    const s = await open(sparkman())
    s.send('check the disk')
    const a = await ask(s)
    s.send('not this')
    expect((await s.takeBack()).text).toBe('not this')
    s.send('the plan too')
    expect(inWindow.some((f) => f.type === 'steer')).toBe(false)
    s.decide(a.requestId, { behavior: 'allow' })
    await turns(s, 1)
    expect(inWindow.filter((f) => f.type === 'steer').map((f) => f.message)).toEqual(['the plan too'])
    expect(users(s)).toEqual(['check the disk', 'the plan too'])
  })

  it('takes model and effort from either side', async () => {
    const { sparkman, terminal } = setup()
    const s = await open(sparkman())
    await s.setModel('ollama/gemma3:27b')
    await s.setEffort('high')
    await vi.waitFor(() => expect([s.summary.model, s.summary.options.effort]).toEqual(['ollama/gemma3:27b', 'high']))
    terminal.get(s.id)!.model('sparkman/qwen3-vl-32b')
    await vi.waitFor(() => expect(s.summary.model).toBe('sparkman/qwen3-vl-32b'))
  })

  it('lets through what the mode says, also while SparkMan is away', async () => {
    const { sparkman, terminal } = setup()
    const one = sparkman()
    const s = await open(one)
    await s.setMode('edits')
    s.send('edit the notes')
    await turns(s, 1)
    await s.setMode('never-ask')
    one.stop()
    terminal.get(s.id)!.type('check the disk')
    await new Promise((r) => setTimeout(r, 200))
    const again = sparkman().store.get(s.id)!
    await turns(again, 2)
    expect(said(again).some((e) => e.kind === 'permission_request')).toBe(false)
    expect(users(again)).toEqual(['edit the notes', 'check the disk'])
  })

  it('goes on after a restart of SparkMan with what waits for an answer', async () => {
    const { sparkman } = setup()
    const one = sparkman()
    const s = await open(one)
    s.send('check the disk')
    const a = await ask(s)
    one.stop()
    const again = sparkman().store.get(s.id)!
    await vi.waitFor(() => expect(again.activity.asks).toBe(true))
    expect(again.summary.state).toBe('running')
    await vi.waitFor(() => again.decide(a.requestId, { behavior: 'allow' }))
    await turns(again, 1)
    expect(said(again).filter((e) => e.kind === 'permission_request')).toHaveLength(1)
    expect(said(again).filter((e) => e.kind === 'tool_use')).toHaveLength(1)
    expect(said(again).filter((e) => e.kind === 'tool_result')).toHaveLength(1)
    expect(users(again)).toEqual(['check the disk'])
  })

  it('answers questions on the page', async () => {
    const { sparkman } = setup()
    const s = await open(sparkman())
    s.send('ask me')
    const a = await ask(s)
    s.decide(a.requestId, { behavior: 'allow', updatedInput: { answers: { 'Which disk should I check?': 'Data' } } })
    await turns(s, 1)
    expect(said(s).findLast((e) => e.kind === 'assistant_text')).toMatchObject({ text: 'You picked Data.' })
  })

  it('leaves a protected folder to the window', async () => {
    const { sparkman, terminal } = setup()
    const s = await open(sparkman(), { mode: 'never-ask' })
    s.send('read the secret')
    const a = await ask(s)
    expect(a.onlyThere).toBe(true)
    expect(() => s.decide(a.requestId, { behavior: 'allow' })).toThrow('only in its window')
    terminal.get(s.id)!.approve('deny')
    await turns(s, 1)
  })

  it('stops a turn, and gives omp’s own commands to the window', async () => {
    const { sparkman, inWindow } = setup()
    const s = await open(sparkman())
    s.send('a long answer')
    await vi.waitFor(() => expect(inWindow.some((f) => f.type === 'prompt')).toBe(true))
    await s.interrupt()
    expect(said(s).at(-2)).toMatchObject({ kind: 'turn_end', stopped: true })
    s.send('/context')
    await vi.waitFor(() => expect(said(s).findLast((e) => e.kind === 'command_output')).toMatchObject({ text: '/context can only be used in the window in tmux.' }))
    s.send('/skill:greet long')
    await turns(s, 2)
    expect(inWindow.findLast((f) => f.type === 'prompt')?.message).toBe('/skill:greet long')
    expect((await s.capabilities()).commands.map((c) => c.name)).toEqual(['compact', 'skill:greet'])
  })

  it.each([['quit', 'omp was closed'], ['switch', 'went on with another']] as const)('goes on here after %s in the window', async (how, notice) => {
    const { sparkman, terminal } = setup()
    const one = sparkman()
    const s = await open(one)
    s.send('check the disk')
    await ask(s)
    terminal.get(s.id)![how]()
    await turns(s, 1)
    expect(said(s).some((e) => e.kind === 'notice' && e.text.includes(notice))).toBe(true)
    expect(s.activity.asks).toBe(false)
    expect(existsSync(path.join(dir, 'w', `${s.id}.sock`))).toBe(false)
    s.send('and here')
    const a = await ask(s)
    s.decide(a.requestId, { behavior: 'allow' })
    await turns(s, 2)
    expect(one.own.filter((f) => f.type === 'prompt')).toHaveLength(1)
  })

  it('isn’t held up by a socket nobody listens at', async () => {
    const { sparkman } = setup()
    const one = sparkman()
    const s = one.store.create({ cwd: dir }) as OmpSession
    writeFileSync(path.join(dir, 'w', `${s.id}.sock`), '')
    s.send('check the disk')
    s.decide((await ask(s)).requestId, { behavior: 'allow' })
    await turns(s, 1)
  })

  it('doesn’t open what is at work', async () => {
    const { sparkman } = setup()
    const s = sparkman().store.create({ cwd: dir }) as OmpSession
    s.send('check the disk')
    await ask(s)
    await expect(s.share()).rejects.toThrow('at work')
  })

  it('opens one from the page, and says so in the list', async () => {
    const { sparkman } = setup()
    const one = sparkman()
    const app = createApp({ store: one.store, omp: { store: one.store, windows: one.windows, models: async () => FAKE_MODELS.map(toOption) }, allowedUsers: [], defaultCwd: dir, fake: true, isLoopback: () => true })
    expect(await (await app.request('/api/omp/health')).json()).toMatchObject({ windows: true })
    const made = await app.request('/api/omp/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: dir, tmux: { name: 'notes' } }) })
    expect(made.status).toBe(201)
    const [first] = (await (await app.request('/api/omp/sessions')).json()) as SessionSummary[]
    expect(first).toMatchObject({ title: 'notes', window: { session: 'notes', pane: '%200' } })
  })
})
