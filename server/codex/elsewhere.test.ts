// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionStore } from '../host-sessions/store.ts'
import { CodexElsewhere } from './elsewhere.ts'
import { createFakeAppServer, createFakeCodexTmux } from './fake-app-server.ts'
import { CodexHost } from './host.ts'
import { toPlans } from './info.ts'
import { CodexScreens } from './screens.ts'
import { CodexSession } from './session.ts'
import { CodexWindows } from './windows.ts'

let dir: string
const cleanup: (() => void)[] = []
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-codex-elsewhere-'))
})
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
  rmSync(dir, { recursive: true, force: true })
})

async function setup() {
  const fake = createFakeAppServer({ delayMs: 1 })
  const open = fake.some('/srv')
  const host = new CodexHost(fake, { shared: true })
  const store = new SessionStore({ dir, defaultCwd: '/srv', defaultMode: 'auto', factory: (summary, events, hooks) => new CodexSession(summary, events, { ...hooks, host }) })
  const elsewhere = new CodexElsewhere({ host, store, processes: () => [...open], end: () => void open.pop(), alive: () => open.length > 0, tickMs: 5, openMs: 10 })
  host.onThread = (id) => void elsewhere.found(id).catch(() => undefined)
  await host.rpc()
  await elsewhere.look()
  cleanup.push(elsewhere.watch(), () => store.closeAll(), () => host.close())
  return { fake, host, store, elsewhere, open }
}

const kinds = (s: { allEvents(): { event: { kind: string } }[] }) => s.allEvents().map((e) => e.event.kind)

describe('Codex sessions nobody started here', () => {
  it('keeps one that is used in a terminal, with its messages, and none for a subagent', async () => {
    const { fake, store } = await setup()
    const hand = fake.byHand('/srv')
    hand.type('How full is the disk?')
    await vi.waitFor(() => expect(store.list().find((s) => s.threadId === hand.threadId)).toMatchObject({ title: 'How full is the disk?', state: 'idle', cwd: '/srv' }))
    const session = store.get(hand.threadId)!
    await vi.waitFor(() => expect(kinds(session)).toContain('turn_end'))
    expect(kinds(session).filter((k) => k === 'user')).toHaveLength(1)
    // from here, in the same thread
    session.send('Say hello')
    await vi.waitFor(() => expect(kinds(session).filter((k) => k === 'turn_end')).toHaveLength(2))
    expect(store.list()).toHaveLength(1)
  })

  it('lists what ended with its last words, and goes on with it', async () => {
    const { store, elsewhere } = await setup()
    const [past, ...more] = elsewhere.past()
    expect(more).toEqual([])
    expect(past).toMatchObject({ id: 'thr_past_1', title: 'Did the backup run last night? Let a helper read the log.', line: { kind: 'said', text: 'It ran: the log says it ended without errors at 2:14 AM.' } })
    const session = elsewhere.resume(past.id)
    await vi.waitFor(() => expect(kinds(session)).toContain('turn_end'))
    expect(elsewhere.past()).toEqual([])
    session.send('Thanks')
    await vi.waitFor(() => expect(kinds(session).filter((k) => k === 'turn_end')).toHaveLength(2))
    expect(store.list()).toHaveLength(1)
    expect(() => elsewhere.resume(past.id)).toThrow('isn’t among the earlier ones')
  })

  it('reads along with a subagent, which belongs to the call that started it', async () => {
    const { elsewhere } = await setup()
    await elsewhere.feed('thr_past_1')!.all()
    expect(elsewhere.subagents('thr_past_1')).toMatchObject([{ id: 'thr_past_helper_00001', name: 'Read the backup log and say how it ended.', state: 'done', toolUseId: 'thr_past_1-1' }])
    const said = await elsewhere.feed('thr_past_1', 'thr_past_helper_00001')!.all()
    expect(said.map((e) => e.event.kind)).toEqual(['user', 'assistant_text', 'checkpoint', 'turn_end'])
    expect(elsewhere.feed('thr_past_1', 'thr_open_1')).toBeNull()
  })

  it('reads along with a terminal that works without the service, and moves it here', async () => {
    const { store, elsewhere, open } = await setup()
    expect(elsewhere.list()).toMatchObject([{ id: 'thr_open_1', title: 'Which page had the most errors today?', state: 'idle' }])
    expect(elsewhere.holds('thr_open_1')).toContain('open in a terminal')
    expect((await elsewhere.feed('thr_open_1')!.all()).map((e) => e.event.kind)).toEqual(['user', 'assistant_text', 'checkpoint', 'turn_end'])
    await elsewhere.take('thr_open_1', false)
    expect(open).toEqual([])
    expect(elsewhere.holds('thr_open_1')).toBeNull()
    const session = store.get('thr_open_1')!
    session.send('And yesterday?')
    await vi.waitFor(() => expect(kinds(session).filter((k) => k === 'turn_end')).toHaveLength(2))
  })

  it('forks at the end of a turn into a thread of its own', async () => {
    const { store } = await setup()
    const session = store.create({}) as CodexSession
    for (const n of [1, 2]) {
      session.send(`Message ${n}`)
      await vi.waitFor(() => expect(kinds(session).filter((k) => k === 'turn_end')).toHaveLength(n))
    }
    const first = session.allEvents().find((e) => e.event.kind === 'checkpoint')!.event as { assistantUuid: string }
    const fork = store.fork(session.id, first.assistantUuid) as CodexSession
    expect(kinds(fork).filter((k) => k === 'user')).toHaveLength(1)
    expect(fork.summary.threadId).toBeUndefined()
    fork.send('Another way')
    await vi.waitFor(() => expect(kinds(fork).filter((k) => k === 'turn_end')).toHaveLength(2))
    expect(fork.summary.threadId).not.toBe(session.summary.threadId)
    expect(fork.summary.forkAt).toBeUndefined()
    expect(kinds(session).filter((k) => k === 'user')).toHaveLength(2)
  })

  it('knows the window of a thread by where it listens, also when the window goes on with another one', async () => {
    const { fake, host } = await setup()
    const hand = fake.byHand('/srv')
    hand.type('Hello')
    const answers = { [hand.threadId]: 41234 } as Record<string, number>
    const asked = { request: async (method: string, params: { threadId: string }) => (method === 'mcpServerStatus/list' ? { data: [{ name: 'codex_tui', httpOrigin: answers[params.threadId] ? `http://127.0.0.1:${answers[params.threadId]}` : null }] } : host.request(method, params)) } as unknown as CodexHost
    let now = 0
    const screens = new CodexScreens(asked, (pid) => (pid === 100 ? [41234] : []), () => (now += 60_000))
    const windows = new CodexWindows({ socket: '/s', tmux: createFakeCodexTmux(fake, [{ session: 'by-hand', cwd: '/srv' }]), screens, freshMs: 0 })
    await vi.waitFor(async () => {
      await windows.look(true)
      expect(windows.of(hand.threadId)?.session).toBe('by-hand')
    })
    const next = fake.byHand('/srv')
    next.type('Something else')
    answers[next.threadId] = 41234
    await vi.waitFor(async () => {
      await windows.look(true)
      expect(windows.of(next.threadId)?.session).toBe('by-hand')
    })
    expect(windows.of(hand.threadId)).toBeUndefined()
  })
})

it('has one row for what is used of the plan', () => {
  expect(toPlans({ primary: { usedPercent: 21, windowDurationMins: 300, resetsAt: 1 }, secondary: null, planType: 'edu' })).toMatchObject([{ profile: '', plan: 'ChatGPT edu', usage: { available: true, windows: [{ key: 'five_hour', utilization: 21 }] } }])
  expect(toPlans({ primary: null, secondary: null, planType: null })).toEqual([])
})
