// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { PastSession, SessionDetail, SessionSummary, SubagentInfo, TerminalSession, TranscriptDetail } from '../../src/host-sessions/protocol.ts'
import { writeSome, type FakeConversation } from './fake-records.ts'
import { createFakeHost, wait } from './fake-sparkman.ts'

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

function setup() {
  made = createFakeHost(dir)
  const { open } = writeSome(made.records, dir)
  return { ...made, ...made.sparkman(undefined, [{ pid: 7, conversation: open, at: 0 }]), open, there: made.records.of(open)! }
}
const words = (s: SessionDetail | TranscriptDetail) => s.events.flatMap(({ event: e }) => (e.kind === 'user' || e.kind === 'assistant_text' ? [e.text] : []))
const talk = (c: FakeConversation, text: string, answer: string) => {
  c.begin({ text })
  c.step({ kind: 'text', text: answer })
  c.end()
}

it('finds one that somebody started in tmux, with what was said before, and both go on with it', async () => {
  const { tmux, get, call } = setup()
  const tui = tmux.byHand('mine', dir)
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
  expect((await call(`/sessions/${s.id}/permissions/${asks[0]}`, { behavior: 'allow' })).status).toBe(200)
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${s.id}`)).at(-1)).toMatch(/42% full/))
  await call(`/sessions/${s.id}/messages`, { text: 'a long one' })
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${s.id}`))).toEqual(['How full is the disk?', expect.stringMatching(/42%/), 'a long one', expect.stringMatching(/word59/)]))
  expect((await get<PastSession[]>('/past')).map((p) => p.title)).toEqual(['Read the update notes'])
  // the window goes on with another one, which is a session of its own
  await wait(() => expect(tui.talk.busy).toBe(false))
  tui.type('/new')
  tui.type('a long new one')
  await wait(async () => expect((await get<SessionSummary[]>('/sessions')).filter((x) => x.window)).toMatchObject([{ title: 'a long new one' }]))
})

it('lists those that ended, with their subagents, and goes on with one here', async () => {
  const { get, call } = setup()
  const [p, ...more] = await get<PastSession[]>('/past')
  expect(more).toEqual([])
  expect(p).toMatchObject({ title: 'Read the update notes', cwd: dir, line: { text: expect.stringContaining('two settings') } })
  expect(words(await get<TranscriptDetail>(`/transcripts/${p.id}`))).toEqual(['What does the update change? Let a helper read the notes.', 'Little: **two settings** have new names.'])
  const [a] = await get<SubagentInfo[]>(`/terminals/${p.id}/subagents`)
  expect(a).toMatchObject({ name: 'Read the notes', type: 'explore', state: 'done' })
  expect(words(await get<TranscriptDetail>(`/transcripts/${p.id}/agents/${a.id}`))).toEqual(['Read the update notes and say what changes.', 'Two settings have new names.'])
  const r = await call<SessionSummary>(`/past/${p.id}/resume`, {})
  expect(r.status).toBeLessThan(300)
  await call(`/sessions/${r.body.id}/messages`, { text: 'a long follow-up' })
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${r.body.id}`))).toHaveLength(4))
  expect(await get('/past')).toEqual([])
})

it('reads along with one in a terminal outside tmux, which nobody else may use, and takes it over', async () => {
  const { get, call, open, there, ended: over } = setup()
  expect(await get<TerminalSession[]>('/terminals')).toMatchObject([{ id: open, title: 'Tidy the scripts folder', state: 'idle', cwd: dir }])
  expect((await call(`/sessions/${open}/messages`, { text: 'hello' })).status).toBeGreaterThanOrEqual(400)
  there.begin({ text: 'And the oldest?' })
  await wait(async () => expect(await get<TerminalSession[]>('/terminals')).toMatchObject([{ state: 'working' }]))
  there.step({ kind: 'text', text: 'backup.sh, from March.' })
  there.end()
  await wait(async () => expect(words(await get<TranscriptDetail>(`/transcripts/${open}`))).toHaveLength(4))
  expect((await call(`/terminals/${open}/take`, { wait: false })).status).toBe(200)
  await wait(async () => expect(await get<TerminalSession[]>('/terminals')).toEqual([]))
  expect(over).toEqual([7])
  const s = await wait(async () => {
    const [one] = await get<SessionSummary[]>('/sessions')
    expect(one).toMatchObject({ title: 'Tidy the scripts folder', state: 'idle' })
    return one
  })
  await call(`/sessions/${s.id}/messages`, { text: 'a long goodbye' })
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${s.id}`))).toHaveLength(6))
})

it('adds what was said in a terminal to a session of its own', async () => {
  const { get, call, open, running, there } = setup()
  await call(`/terminals/${open}/take`, { wait: true })
  // somebody was quick, before anybody looked
  talk(there, 'And today, once more?', 'Still three.')
  running.push({ pid: 8, conversation: open, at: 0 })
  await wait(async () => expect(await get('/sessions')).toEqual([]))
  expect((await call(`/sessions/${open}/messages`, { text: 'hello' })).status).toBe(409)
  talk(there, 'And yesterday?', 'The same three.')
  running.splice(0)
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${open}`)).slice(2)).toEqual(['And today, once more?', 'Still three.', 'And yesterday?', 'The same three.']))
})

it('says that messages were taken back there', async () => {
  const { tmux, get } = setup()
  const tui = tmux.byHand('mine', dir)
  tui.type('a long one')
  tui.type('another long one')
  await wait(async () => expect((await get<SessionSummary[]>('/sessions'))[0]).toMatchObject({ state: 'idle' }))
  const [{ id }] = await get<SessionSummary[]>('/sessions')
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${id}`))).toHaveLength(4))
  tui.talk.c.back()
  await wait(async () => expect((await get<SessionDetail>(`/sessions/${id}`)).events.map((e) => e.event).findLast((e) => e.kind === 'notice')).toMatchObject({ text: expect.stringContaining('taken back in the terminal') }))
})
