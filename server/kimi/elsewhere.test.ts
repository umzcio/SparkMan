// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { PastSession, SessionDetail, SessionSummary, SubagentInfo, TerminalSession, TranscriptDetail } from '../../src/host-sessions/protocol.ts'
import { asked, ended, said, writeSome } from './fake-records.ts'
import { createFakeHost, wait } from './fake-sparkman.ts'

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

function setup() {
  made = createFakeHost(dir)
  const { open } = writeSome(made.records, dir)
  return { ...made, ...made.sparkman(undefined, [{ pid: 7, conversation: open }]), open }
}
const words = (s: SessionDetail | TranscriptDetail) => s.events.flatMap(({ event: e }) => (e.kind === 'user' || e.kind === 'assistant_text' ? [e.text] : []))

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
  expect((await call(`/sessions/${s.id}/permissions/${asks[0]}`, { behavior: 'allow', forSession: true })).status).toBe(200)
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${s.id}`)).at(-1)).toMatch(/42% full/))
  await call(`/sessions/${s.id}/messages`, { text: 'and again' })
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${s.id}`))).toEqual(['How full is the disk?', expect.stringMatching(/42%/), 'and again', expect.stringMatching(/42%/)]))
  expect((await get<PastSession[]>('/past')).map((p) => p.title)).toEqual(['Check the certificate dates'])
  // the window goes on with another one, which is a session of its own
  tui.type('/new')
  tui.type('a long new one')
  await wait(async () => expect((await get<SessionSummary[]>('/sessions')).filter((x) => x.window)).toMatchObject([{ title: 'a long new one' }]))
})

it('lists those that ended, with their subagents, and goes on with one here or in tmux', async () => {
  const { get, call } = setup()
  const [p] = await get<PastSession[]>('/past')
  expect(p).toMatchObject({ title: 'Check the certificate dates', cwd: dir, line: { text: 'The next one runs out in 61 days.' } })
  expect(words(await get<TranscriptDetail>(`/transcripts/${p.id}`))).toEqual(['When do the certificates run out? Let a helper look.', 'The next one runs out in **61 days**.'])
  const [a] = await get<SubagentInfo[]>(`/terminals/${p.id}/subagents`)
  expect(a).toMatchObject({ name: 'Read the dates', type: 'explore', state: 'done' })
  expect(words(await get<TranscriptDetail>(`/transcripts/${p.id}/agents/${a.id}`))).toEqual(['Read the dates of the certificates.', 'The next one runs out in 61 days.'])
  const r = await call<SessionSummary>(`/past/${p.id}/resume`, {})
  expect(r.status).toBeLessThan(300)
  await call(`/sessions/${r.body.id}/messages`, { text: 'a long follow-up' })
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${r.body.id}`))).toHaveLength(4))
  expect(await get('/past')).toEqual([])
})

it('reads along with one in a terminal outside tmux, which nobody else may use, and takes it over', async () => {
  const { get, call, open, records, ended: over } = setup()
  expect(await get<TerminalSession[]>('/terminals')).toMatchObject([{ id: open, title: 'Sort the photo folders', state: 'idle', cwd: dir }])
  expect((await call(`/sessions/${open}/messages`, { text: 'hello' })).status).toBeGreaterThanOrEqual(400)
  records.write(open, asked('And the smallest?', 1))
  await wait(async () => expect(await get<TerminalSession[]>('/terminals')).toMatchObject([{ state: 'working' }]))
  records.write(open, said('The one from March.'))
  records.write(open, ended(1))
  await wait(async () => expect(words(await get<TranscriptDetail>(`/transcripts/${open}`))).toHaveLength(4))
  expect((await call(`/terminals/${open}/take`, { wait: false })).status).toBe(200)
  await wait(async () => expect(await get<TerminalSession[]>('/terminals')).toEqual([]))
  expect(over).toEqual([7])
  const s = await wait(async () => {
    const [one] = await get<SessionSummary[]>('/sessions')
    expect(one).toMatchObject({ title: 'Sort the photo folders', state: 'idle' })
    return one
  })
  await call(`/sessions/${s.id}/messages`, { text: 'a long goodbye' })
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${s.id}`))).toHaveLength(6))
})

it('adds what was said in a terminal to a session of its own', async () => {
  const { get, call, open, running, records } = setup()
  await call(`/terminals/${open}/take`, { wait: true })
  // somebody was quick, before anybody looked
  for (const l of [asked('And today, once more?', 1), said('Still the summer.'), ended(1)]) records.write(open, l)
  running.push({ pid: 8, conversation: open })
  await wait(async () => expect(await get('/sessions')).toEqual([]))
  expect(await get<TerminalSession[]>('/terminals')).toMatchObject([{ id: open }])
  expect((await call(`/sessions/${open}/messages`, { text: 'hello' })).status).toBe(409)
  for (const l of [asked('And yesterday?', 2), said('The same one.'), ended(2)]) records.write(open, l)
  running.splice(0)
  await wait(async () => expect(words(await get<SessionDetail>(`/sessions/${open}`)).slice(2)).toEqual(['And today, once more?', 'Still the summer.', 'And yesterday?', 'The same one.']))
})
