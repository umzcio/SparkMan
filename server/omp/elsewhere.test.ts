// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PastSession, SessionDetail, SessionSummary, SubagentInfo, TerminalSession, TranscriptDetail } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { OmpElsewhere } from './elsewhere.ts'
import { createFakeOmp, FAKE_MODELS } from './fake-omp.ts'
import { asked, FakeOmpFile, said, writeSome } from './fake-records.ts'
import { createFakeOmpTmux, type FakeOmpWindow } from './fake-window.ts'
import { toOption } from './models.ts'
import { OmpRecords, type OmpProcess } from './records.ts'
import { OmpSession } from './session.ts'
import { shareTerminals, writeShare } from './share.ts'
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

function setup() {
  const [home, folder] = [path.join(dir, 'omp'), path.join(dir, 'w')]
  mkdirSync(folder, { mode: 0o700 })
  const files = writeSome(home, dir)
  const running: OmpProcess[] = [{ pid: 7, file: files.open }]
  const ended: number[] = []
  const terminal = new Map<string, FakeOmpWindow>()
  const host = createFakeOmp({ delayMs: 2, home })
  const { tools } = host.lookups!()!
  const { tmux, found } = createFakeOmpTmux(host.start, (id, w) => terminal.set(id, w), { session: 'mine', cwd: dir, folder, lookups: tools })
  const windows = new OmpWindows({ dir: folder, bin: '/opt/omp', env: { PATH: '/bin' }, bridge: '/srv/bridge.ts', lookups: () => tools, tmux, found, freshMs: 0, tickMs: 5 })
  host.windows = windows
  const store = new SessionStore({ dir, defaultCwd: dir, defaultMode: 'ask', factory: (summary, events, hooks) => new OmpSession(summary, events, { ...hooks, host, filesDir: path.join(dir, 'files') }) })
  const elsewhere = new OmpElsewhere({ store, windows, records: new OmpRecords([home], 20), processes: () => [...running], end: (pid) => (ended.push(pid), running.splice(0)), alive: (pid) => running.some((p) => p.pid === pid), tickMs: 5 })
  windows.follow = (id) => elsewhere.follow(id)
  ends.push(() => terminal.forEach((w) => w.quit()), windows.watch(15), elsewhere.watch(15), () => store.closeAll())
  const app = createApp({ store: new SessionStore({ dir: path.join(dir, 'claude'), defaultCwd: dir, factory: () => { throw new Error('not here') } }), omp: { store, models: async () => FAKE_MODELS.map(toOption), windows, elsewhere }, allowedUsers: [], defaultCwd: dir, fake: true, isLoopback: () => true })
  const call = async <T>(at: string, body?: object): Promise<{ status: number; body: T }> => {
    const r = await app.request(`/api/omp${at}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
    return { status: r.status, body: (await r.json()) as T }
  }
  const get = async <T>(at: string) => (await call<T>(at)).body
  const sessionFiles = () => readdirSync(path.join(home, 'sessions'), { recursive: true }).filter((f) => /^[^/]+\/[^/]+\.jsonl$/.test(String(f)))
  return { store, windows, terminal, running, ended, files, call, get, sessionFiles }
}

const wait = <T>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 4000, interval: 10 })
const words = (s: SessionDetail | TranscriptDetail) => s.events.flatMap(({ event: e }) => (e.kind === 'user' || e.kind === 'assistant_text' ? [e.text] : []))
const kinds = (s: SessionDetail) => s.events.map(({ event: e }) => e.kind)
const idOf = (file: string) => /_([\w-]+)\.jsonl$/.exec(file)![1]
const full = expect.stringContaining('42% full')
const approve = (s: OmpSession, n: number) => wait(() => {
  const all = s.allEvents().map((e) => e.event)
  const open = all.findLast((e) => e.kind === 'permission_request' && !all.some((r) => r.kind === 'permission_resolved' && r.requestId === e.requestId))
  if (open?.kind === 'permission_request') s.decide(open.requestId, { behavior: 'allow' })
  expect(all.filter((e) => e.kind === 'turn_end')).toHaveLength(n)
  expect(s.summary.state).toBe('idle')
})

it('finds one that somebody started in tmux, with what was said before, and both go on with it', async () => {
  const { terminal, get, call, store } = setup()
  // nobody said anything yet
  await new Promise((r) => setTimeout(r, 60))
  expect(await get('/sessions')).toEqual([])
  terminal.get('mine')!.type('How full is the disk?')
  const [s] = await wait(async () => {
    const all = await get<SessionSummary[]>('/sessions')
    expect(all).toMatchObject([{ title: 'How full is the disk?', window: { session: 'mine' }, cwd: dir, asks: true }])
    return all
  })
  await approve(store.get(s.id) as OmpSession, 1)
  await call(`/sessions/${s.id}/messages`, { text: 'What does the lookup say?' })
  await wait(async () => expect(kinds(await get(`/sessions/${s.id}`)).filter((k) => k === 'checkpoint')).toHaveLength(2))
  const all = await get<SessionDetail>(`/sessions/${s.id}`)
  expect(words(all)).toEqual(['How full is the disk?', full, 'What does the lookup say?', expect.stringContaining('SparkMan says')])
  // it keeps to its own rules until somebody picks a mode here
  expect(kinds(all).filter((k) => k === 'permission_request')).toHaveLength(1)
  expect((await get<PastSession[]>('/past')).map((p) => p.title)).toEqual(['Check the nightly backup'])
})

it('stays with a window that goes on with another conversation', async () => {
  const { terminal, get, store } = setup()
  terminal.get('mine')!.type('make a plan')
  const [first] = await wait(async () => {
    const all = await get<SessionSummary[]>('/sessions')
    expect(all).toMatchObject([{ state: 'idle', window: { session: 'mine' } }])
    return all
  })
  terminal.get('mine')!.switch()
  await wait(() => expect(store.get(first.id)!.allEvents().map((e) => e.event)).toContainEqual(expect.objectContaining({ kind: 'notice', text: expect.stringContaining('went on with another') })))
  terminal.get('mine')!.type('a second plan')
  await wait(async () => expect((await get<SessionSummary[]>('/sessions')).map((s) => [s.title, s.window?.session]).sort()).toEqual([['a second plan', 'mine'], ['make a plan', undefined]]))
})

it('lists those that ended, with their subagents, and goes on with one here or in tmux', async () => {
  const { get, call, files, store, windows } = setup()
  const [past] = await get<PastSession[]>('/past')
  expect(past).toMatchObject({ id: idOf(files.ended), title: 'Check the nightly backup', cwd: dir, line: { kind: 'said', text: expect.stringContaining('without errors') } })
  const all = await get<TranscriptDetail>(`/transcripts/${past.id}`)
  expect(words(all)).toEqual(['Did the backup run last night? Let a helper read the log.', 'It ran: the log says it ended **without errors** at 2:14 AM.'])
  const [agent] = await get<SubagentInfo[]>(`/terminals/${past.id}/subagents`)
  expect(agent).toMatchObject({ name: 'LogReader', type: 'general', state: 'done', toolUseId: 'call-1' })
  expect(words(await get(`/transcripts/${past.id}/agents/${agent.id}`))).toEqual(['Read the backup log and say how it ended.', 'It ended without errors at 2:14 AM.'])
  expect((await call(`/transcripts/nobody/agents/${agent.id}`)).status).toBe(404)
  expect((await call<SessionSummary>(`/past/${past.id}/resume`, {})).body).toMatchObject({ id: past.id, title: past.title, threadId: files.ended })
  expect(await get('/past')).toEqual([])
  await call(`/sessions/${past.id}/messages`, { text: 'And today?' })
  await approve(store.get(past.id) as OmpSession, 2)
  expect((await call<{ session: string }>(`/sessions/${past.id}/window`, {})).body.session).toBe('Check-the-nightly-backup')
  expect(windows.of(past.id)?.session).toBe('Check-the-nightly-backup')
})

it('reads along with one in a terminal it has no part in, and takes it over', async () => {
  const { get, call, files, ended } = setup()
  const id = idOf(files.open)
  expect(await get<TerminalSession[]>('/terminals')).toMatchObject([{ id, title: 'Look through the web logs', state: 'idle' }])
  expect(words(await get(`/transcripts/${id}`))).toEqual(['Which page had the most errors today?', 'The search page: 12 of 19 errors.'])
  expect((await call(`/terminals/${id}/take`, { wait: false })).status).toBe(200)
  expect(ended).toEqual([7])
  expect(await get('/terminals')).toEqual([])
  expect(await get<SessionSummary[]>('/sessions')).toMatchObject([{ id, title: 'Look through the web logs' }])
})

it('adds what was said in a terminal to a session of its own', async () => {
  const { get, call, files, running } = setup()
  const id = idOf(files.open)
  await call(`/terminals/${id}/take`, { wait: true })
  running.push({ pid: 8, file: files.open })
  await wait(async () => expect(await get('/sessions')).toEqual([]))
  expect((await call(`/sessions/${id}/messages`, { text: 'hello' })).status).toBe(409)
  const there = FakeOmpFile.open(files.open)
  there.say(asked('And yesterday?'))
  there.say(said('The same one.'))
  running.splice(0)
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${id}`)).slice(2)).toEqual(['And yesterday?', 'The same one.']))
})

it('forks after an answer, and leaves the other conversation as it is', async () => {
  const { store, sessionFiles } = setup()
  const s = store.create({ cwd: dir }) as OmpSession
  s.send('make a plan')
  await approve(s, 1)
  s.send('check the disk')
  await approve(s, 2)
  const before = [readFileSync(s.summary.threadId!, 'utf8'), sessionFiles().length] as const
  const [first] = s.allEvents().flatMap(({ event: e }) => (e.kind === 'checkpoint' ? [e.assistantUuid] : []))
  const f = store.fork(s.id, first) as OmpSession
  f.send('another way')
  await approve(f, 2)
  const its = FakeOmpFile.open(f.summary.threadId!).branch().flatMap((e) => (e.message?.role === 'user' ? [(e.message.content as { text: string }[])[0].text] : []))
  expect(its).toEqual(['make a plan', 'another way'])
  expect(readFileSync(s.summary.threadId!, 'utf8')).toBe(before[0])
  // the copy it was cut from goes with the process that made it
  f.close()
  await wait(() => expect(sessionFiles()).toHaveLength(before[1] + 1))
})

it('forks one that is open in tmux, without a word of it getting into that window', async () => {
  const { store, terminal, windows, get, call } = setup()
  terminal.get('mine')!.type('make a plan')
  const [s] = await wait(async () => {
    const all = await get<SessionSummary[]>('/sessions')
    expect(all).toMatchObject([{ state: 'idle', window: { session: 'mine' } }])
    return all
  })
  const mine = store.get(s.id) as OmpSession
  await approve(mine, 1)
  const before = words(await get(`/sessions/${s.id}`))
  const [at] = mine.allEvents().flatMap(({ event: e }) => (e.kind === 'checkpoint' ? [e.assistantUuid] : []))
  const f = store.fork(s.id, at) as OmpSession
  expect(windows.has(f.id)).toBe(false)
  expect((await call(`/sessions/${f.id}/messages`, { text: 'another way' })).status).toBeLessThan(300)
  await approve(f, 2)
  expect(words(await get(`/sessions/${f.id}`)).filter((w) => w === 'another way')).toHaveLength(1)
  expect(words(await get(`/sessions/${s.id}`))).toEqual(before)
  expect(f.summary.threadId).not.toBe(mine.summary.threadId)
  expect(await get<SessionSummary[]>('/sessions')).toEqual(expect.arrayContaining([expect.objectContaining({ id: s.id, window: expect.objectContaining({ session: 'mine' }) })]))
})

it('looks something up in SparkMan without asking, and stops a subagent', async () => {
  const { store, get } = setup()
  const s = store.create({ cwd: dir }) as OmpSession
  s.send('do a lookup')
  await approve(s, 1)
  const all = s.allEvents().map((e) => e.event)
  expect(all.some((e) => e.kind === 'permission_request')).toBe(false)
  expect(all).toContainEqual(expect.objectContaining({ kind: 'tool_use', name: 'mcp__sparkman__temperatures' }))
  expect(all.findLast((e) => e.kind === 'assistant_text')).toMatchObject({ text: 'SparkMan says: spark-01 is at 61 °C.' })
  s.send('let a helper look')
  await wait(() => {
    const a = s.allEvents().findLast((e) => e.event.kind === 'permission_request')!.event
    if (a.kind === 'permission_request' && s.activity.asks) s.decide(a.requestId, { behavior: 'allow' })
    expect(s.activity.tasks).toBe(1)
  })
  await wait(async () => expect(await get(`/terminals/${s.id}/subagents`)).toMatchObject([{ name: 'Reader', state: 'running' }]))
  await s.stopTask('Reader')
  await wait(() => expect(s.activity.tasks).toBe(0))
  expect(await get(`/terminals/${s.id}/subagents`)).toMatchObject([{ name: 'Reader', state: 'done' }])
  await expect(s.stopTask('Reader')).rejects.toThrow('any more')
})

it('puts its extension into omp’s own folder and takes it out, and leaves a file that isn’t its own', () => {
  const home = path.join(dir, 'home')
  const file = path.join(home, 'extensions', 'sparkman.ts')
  expect(() => shareTerminals('on', { home, share: null })).toThrow('start SparkMan first')
  writeShare(dir, { windows: '/srv/w', bridge: '/srv/bridge.ts', lookups: [] })
  expect(JSON.parse(readFileSync(path.join(dir, 'share.json'), 'utf8'))).toMatchObject({ bridge: '/srv/bridge.ts', env: { SPARKMAN_OMP_WINDOWS: '/srv/w' } })
  const share = path.join(dir, 'share.json')
  expect([shareTerminals('status', { home, share }), shareTerminals('on', { home, share }), shareTerminals('status', { home, share })]).toEqual([false, true, true])
  expect(readFileSync(file, 'utf8')).toContain(JSON.stringify(share))
  expect([shareTerminals('off', { home, share }), readdirSync(path.dirname(file))]).toEqual([false, []])
  writeFileSync(file, '// mine')
  expect(() => shareTerminals('off', { home, share })).toThrow('isn’t SparkMan’s')
  expect(readFileSync(file, 'utf8')).toBe('// mine')
})
