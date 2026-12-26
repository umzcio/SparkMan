// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PastSession, SessionDetail, SessionSummary, SubagentInfo, TerminalSession, TranscriptDetail } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { AgyElsewhere } from './elsewhere.ts'
import { createFakeAgy } from './fake-agy.ts'
import { asked, said, writeSome } from './fake-records.ts'
import { createFakeAgyWindows } from './fake-window.ts'
import type { AgyProcess } from './records.ts'
import { AntigravitySession } from './session.ts'

let dir: string
const ends: (() => void)[] = []
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sm-agy-'))
})
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end()
  rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const fake = createFakeAgyWindows({ delayMs: 4, home: path.join(dir, 'home'), freshMs: 0, tickMs: 5, everyMs: 10, typeMs: 3 })
  const { open } = writeSome(fake.records, dir)
  const running: AgyProcess[] = [{ pid: 7, conversation: open }]
  const host = createFakeAgy({})
  const windows = (host.windows = fake.windows)
  const store = new SessionStore({ dir, defaultCwd: dir, defaultMode: 'default', factory: (summary, events, hooks) => new AntigravitySession(summary, events, { ...hooks, host, quietMs: 30, arriveMs: 150, filesDir: path.join(dir, 'files', summary.id) }) })
  const ended: number[] = []
  const elsewhere = new AgyElsewhere({ store, records: windows.records, windows, processes: () => [...running], tickMs: 5, end: (pid) => (ended.push(pid), running.splice(0)), alive: (pid) => running.some((p) => p.pid === pid) })
  windows.follow = (id) => elsewhere.follow(id)
  windows.looked = () => elsewhere.look()
  windows.before = () => store.list().flatMap((s) => (s.transcriptSeq !== undefined && s.threadId ? [s.threadId] : []))
  ends.push(fake.quit, windows.watch(15), () => store.closeAll())
  const app = createApp({ store: new SessionStore({ dir: path.join(dir, 'claude'), defaultCwd: dir, factory: () => { throw new Error('not here') } }), antigravity: { store, models: host.models, plans: host.plans, windows, elsewhere }, allowedUsers: [], defaultCwd: dir, fake: true })
  const env = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } } }
  const call = async <T>(at: string, body?: object): Promise<{ status: number; body: T }> => {
    const r = await app.request(`http://localhost/api/antigravity${at}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}, env)
    return { status: r.status, body: (await r.json()) as T }
  }
  const get = async <T>(at: string) => (await call<T>(at)).body
  return { fake, store, windows, elsewhere, running, ended, open, call, get }
}

const wait = <T>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 4000, interval: 10 })
const words = (s: SessionDetail | TranscriptDetail) => s.events.flatMap(({ event: e }) => (e.kind === 'user' || e.kind === 'assistant_text' ? [e.text] : []))

it('finds one that somebody started in tmux, with what was said before, and both go on with it', async () => {
  const { fake, get, call } = setup()
  const tui = fake.byHand('mine', dir)
  // nobody said anything yet
  await new Promise((r) => setTimeout(r, 60))
  expect(await get('/sessions')).toEqual([])
  tui.type('How full is the disk?')
  const [s] = await wait(async () => {
    const all = await get<SessionSummary[]>('/sessions')
    expect(all).toMatchObject([{ title: 'How full is the disk?', window: { session: 'mine' }, asks: true, cwd: dir }])
    return all
  })
  const asks = (await get<SessionDetail>(`/sessions/${s.id}`)).events.flatMap(({ event: e }) => (e.kind === 'permission_request' ? [e.requestId] : []))
  expect((await call(`/sessions/${s.id}/permissions/${asks[0]}`, { behavior: 'allow', always: true })).status).toBe(200)
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${s.id}`)).at(-1)).toMatch(/42% full/))
  await call(`/sessions/${s.id}/messages`, { text: 'and again' })
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${s.id}`))).toEqual(['How full is the disk?', expect.stringMatching(/42%/), 'and again', expect.stringMatching(/42%/)]))
  // it isn't among those that ended
  expect((await get<PastSession[]>('/past')).map((p) => p.title)).toEqual(['Check the nightly backup'])
})

it('stays with a window that goes on with another conversation', async () => {
  const { fake, get, store } = setup()
  const tui = fake.byHand('mine', dir)
  tui.type('/compact')
  await wait(async () => expect(await get('/sessions')).toHaveLength(1))
  const [first] = await get<SessionSummary[]>('/sessions')
  tui.clear()
  await wait(async () => expect((await get<SessionSummary[]>('/sessions'))[0].window).toBeUndefined())
  await wait(() => expect(store.get(first.id)!.allEvents().map((e) => e.event)).toContainEqual(expect.objectContaining({ kind: 'notice', text: expect.stringContaining('Another conversation') })))
  tui.type('something new, a long one')
  await wait(async () => expect((await get<SessionSummary[]>('/sessions')).filter((s) => s.window)).toMatchObject([{ title: 'something new, a long one', window: { session: 'mine' } }]))
})

it('lists those that ended, with their subagents, and goes on with one here or in tmux', async () => {
  const { get, call, windows } = setup()
  const [past] = await get<PastSession[]>('/past')
  expect(past).toMatchObject({ title: 'Check the nightly backup', cwd: dir, line: { kind: 'said', text: expect.stringContaining('without errors') } })
  const all = await get<TranscriptDetail>(`/transcripts/${past.id}`)
  expect(words(all)).toEqual(['Did the backup run last night? Let a helper read the log.', 'It ran: the log says it ended **without errors** at 2:14 AM.'])
  const [agent] = await get<SubagentInfo[]>(`/terminals/${past.id}/subagents`)
  expect(agent).toMatchObject({ name: 'Log reader', state: 'done', toolUseId: all.events.flatMap(({ event: e }) => (e.kind === 'tool_use' ? [e.toolUseId] : []))[0] })
  expect(words(await get(`/transcripts/${past.id}/agents/${agent.id}`))).toEqual(['Read the backup log and say how it ended.', 'It ended without errors at 2:14 AM.'])
  // only through the session it belongs to
  expect((await call(`/transcripts/nobody/agents/${agent.id}`)).status).toBe(404)
  expect((await call<SessionSummary>(`/past/${past.id}/resume`, {})).body).toMatchObject({ id: past.id, title: past.title, threadId: past.id, state: 'idle' })
  expect(await get('/past')).toEqual([])
  const { body: to } = await call<{ session: string }>(`/sessions/${past.id}/window`, {})
  expect(to.session).toBe('Check-the-nightly-backup')
  expect(windows.of(past.id)?.session).toBe(to.session)
})

it('reads along with one in a terminal outside tmux, which nobody else may use, and takes it over', async () => {
  const { get, call, open, ended } = setup()
  expect(await get<TerminalSession[]>('/terminals')).toMatchObject([{ id: open, title: 'Look through the web logs', state: 'idle' }])
  expect(words(await get(`/transcripts/${open}`))).toHaveLength(2)
  expect((await call(`/names/${open}`, { title: 'x' })).status).toBe(409)
  expect((await call(`/terminals/${open}/take`, { wait: false })).status).toBe(200)
  expect(ended).toEqual([7])
  expect(await get('/terminals')).toEqual([])
  expect(await get<SessionSummary[]>('/sessions')).toMatchObject([{ id: open, title: 'Look through the web logs' }])
  expect(words(await get<SessionDetail>(`/sessions/${open}`))).toHaveLength(2)
})

it('adds what was said in a terminal to a session of its own', async () => {
  const { get, call, open, running, fake } = setup()
  await call(`/terminals/${open}/take`, { wait: true })
  // somebody was quick, before anybody looked
  fake.records.write({ id: open, title: 'Look through the web logs', cwd: dir, at: Date.now() + 5000, lines: [asked('And today, once more?'), said('Still the search page.')] })
  running.push({ pid: 8, conversation: open })
  await wait(async () => expect(await get('/sessions')).toEqual([]))
  expect(await get<TerminalSession[]>('/terminals')).toMatchObject([{ id: open }])
  expect((await call(`/sessions/${open}/messages`, { text: 'hello' })).status).toBe(409)
  fake.records.write({ id: open, title: 'Look through the web logs', cwd: dir, at: Date.now() + 9000, lines: [asked('And yesterday?'), said('The same one.')] })
  running.splice(0)
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${open}`)).slice(2)).toEqual(['And today, once more?', 'Still the search page.', 'And yesterday?', 'The same one.']))
})
