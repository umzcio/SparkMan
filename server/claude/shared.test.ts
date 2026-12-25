// @vitest-environment node
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EventEnvelope, SessionSummary, TerminalScreen, TerminalSession, TranscriptDetail } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { createFakeQuery } from './fake-query.ts'
import { FakeTerminals } from './fake-terminals.ts'
import { createFakeProfiles } from './profiles.ts'

const DOCS = '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a03'
const SUITE = '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a01'
const OUTSIDE = '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a02'

/** One Claude, written to in its tmux window and from here: the real routes, with a window that only exists here. */
describe('a session in tmux, used from here', () => {
  let home: string
  let terminals: FakeTerminals
  let store: SessionStore
  let app: ReturnType<typeof createApp>

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'shared-'))
    const profiles = createFakeProfiles(path.join(home, 'home'))
    terminals = new FakeTerminals(path.join(home, 'home'), { profiles, onTaking: () => undefined, onTaken: () => undefined, onStarted: () => undefined })
    store = new SessionStore({ dir: path.join(home, 'data'), queryFn: createFakeQuery(), defaultCwd: '/', profiles })
    app = createApp({ store, claudeProfiles: profiles, terminals, claudeModels: { window: async (model, profile) => (model === 'claude-opus-5-5' && profile === 'claude-work' ? 1_000_000 : null), list: async (profile) => (profile === 'claude-work' ? [{ value: 'opus', displayName: 'Opus 5.5', description: '' }] : []), commands: async (profile, cwd) => [{ name: `${profile}:${cwd}`, description: '', argumentHint: '' }], usage: async () => null }, allowedUsers: [], defaultCwd: '/', fake: true, isLoopback: () => true })
  })
  afterEach(() => {
    terminals.close()
    rmSync(home, { recursive: true, force: true })
  })

  const call = async <T = { error?: string }>(url: string, body?: unknown) => {
    const r = await app.request(`/api/claude${url}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, body: (await r.json()) as T }
  }
  const said = async (id: string) => (await call<TranscriptDetail>(`/transcripts/${id}`)).body.events.map((e: EventEnvelope) => e.event)
  const state = async (id: string) => (await call<TerminalSession[]>('/terminals')).body.find((t) => t.id === id)?.state
  const screen = async (id: string) => (await call<TerminalScreen>(`/terminals/${id}/screen`)).body

  it('takes a message and answers it, still in tmux', async () => {
    expect((await call(`/terminals/${DOCS}/messages`, { text: 'Fix the links, too.' })).status).toBe(202)
    expect(await said(DOCS)).toContainEqual(expect.objectContaining({ kind: 'user', text: 'Fix the links, too.' }))
    expect(await state(DOCS)).toBe('working')
    await expect.poll(() => state(DOCS), { timeout: 4000 }).toBe('idle')
    expect(await said(DOCS)).toContainEqual(expect.objectContaining({ kind: 'assistant_text', text: 'Done, in this terminal.' }))
    expect(store.list()).toEqual([])
  })

  it('writes to a window where somebody looks at an earlier message, and keeps what they had begun', async () => {
    const box = terminals.windowOf(DOCS)!
    box.box = 'half written'
    for (const key of ['Up', 'Up']) box.key(key)
    expect(await screen(DOCS)).toMatchObject({ ready: true })
    expect((await call(`/terminals/${DOCS}/messages`, { text: 'Fix the links, too.' })).status).toBe(202)
    expect((await said(DOCS)).filter((e) => e.kind === 'user').at(-1)).toMatchObject({ text: 'Fix the links, too.' })
    expect(box.box).toBe('half written')
  })

  it('takes back what waits in the window, and leaves a half-written message there', async () => {
    const back = () => call<{ text?: string; files?: string[]; error?: string }>(`/terminals/${SUITE}/take-back`, {})
    expect(await back()).toEqual({ status: 409, body: { error: 'Claude has already read it.' } })
    await call(`/terminals/${SUITE}/messages`, { text: 'Then <b>write</b> it up.' })
    await call(`/terminals/${SUITE}/messages`, { text: 'With this.\nAll of it.', files: [{ name: 'notes.txt', data: Buffer.from('notes').toString('base64') }] })
    const box = terminals.windowOf(SUITE)!
    box.box = 'half written'
    expect(await back()).toEqual({ status: 200, body: { text: 'Then <b>write</b> it up.\n\nWith this.\nAll of it.', files: ['notes.txt'] } })
    expect(box.box).toBe('half written')
    expect((await said(SUITE)).at(-1)).toEqual({ kind: 'queued', on: false })
    box.box = ''
    // the picture is only in the window
    await call(`/terminals/${SUITE}/messages`, { text: 'Like this.', images: [{ mediaType: 'image/png', data: Buffer.from('png').toString('base64') }] })
    expect((await back()).body.error).toContain('A picture is part of it')
    expect((await call(`/terminals/${OUTSIDE}/take-back`, {})).status).toBe(409)
  })

  it('says what can be typed after a slash there, for its login and folder', async () => {
    expect((await call(`/terminals/${DOCS}/commands`)).body).toEqual([expect.objectContaining({ name: 'claude-work:/srv/docs' })])
    // nothing can be typed into this one
    expect((await call(`/terminals/${OUTSIDE}/commands`)).body).toEqual([])
  })

  it('takes files and pictures along', async () => {
    const png = { mediaType: 'image/png', data: Buffer.from('png').toString('base64') }
    const { status } = await call(`/terminals/${DOCS}/messages`, { text: 'Look at these.', images: [png], files: [{ name: 'my notes.txt', data: Buffer.from('notes').toString('base64') }] })
    expect(status).toBe(202)
    expect((await said(DOCS)).filter((e) => e.kind === 'user').at(-1)).toMatchObject({ text: 'Look at these.', images: 1, files: [{ name: 'my notes.txt', size: 5 }] })
    const file = await app.request(`/api/claude/sessions/${DOCS}/files/my%20notes.txt`)
    expect(await file.text()).toBe('notes')
  })

  it('hands out the pictures Claude looked at, also one that is only just being written down', async () => {
    const picture = (name: string) => app.request(`/api/claude/sessions/${DOCS}/files/${name}`)
    await call(`/terminals/${DOCS}/messages`, { text: 'Look at the chart.' })
    await expect.poll(async () => (await said(DOCS)).some((e) => e.kind === 'tool_result'), { timeout: 4000 }).toBe(true)
    const [name] = (await said(DOCS)).flatMap((e) => (e.kind === 'tool_result' ? (e.pictures ?? []) : []))
    const there = await picture(name)
    expect(there.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await there.arrayBuffer()).subarray(1, 4).toString()).toBe('PNG')

    const file = readdirSync(home, { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith(`${DOCS}.jsonl`))!
    const soon = picture('seen-toolu_late-0.png')
    setTimeout(() => appendFileSync(path.join(home, file), `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_late', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'bGF0ZQ==' } }] }] } })}\n`), 200)
    expect(await (await soon).text()).toBe('late')
    expect((await picture('seen-1-0.png')).status).toBe(404)
  })

  it('answers a question, but only the one that is there', async () => {
    await call(`/terminals/${DOCS}/messages`, { text: 'ask me something' })
    await expect.poll(() => state(DOCS), { timeout: 4000 }).toBe('waiting')
    const asked = await screen(DOCS)
    expect(asked.options.map((o) => o.label)).toEqual(['Half', 'A third', 'Type something else'])
    const files = [{ name: 'a.txt', data: '' }]
    expect((await call(`/terminals/${DOCS}/messages`, { text: 'hello?', files })).body.error).toContain('Something is open in that window')
    // nothing was saved for it
    expect(readdirSync(path.join(home, 'data'))).not.toContain('files')
    expect((await call(`/terminals/${DOCS}/answer`, { screen: 'older', key: '1' })).status).toBe(409)
    expect((await call(`/terminals/${DOCS}/answer`, { screen: asked.id, key: '3', words: ' ' })).status).toBe(400)
    expect((await call<TerminalScreen>(`/terminals/${DOCS}/answer`, { screen: asked.id, key: '3', words: 'two thirds' })).body.ready).toBe(true)
    await expect.poll(async () => (await said(DOCS)).filter((e) => e.kind === 'assistant_text').at(-1), { timeout: 4000 }).toMatchObject({ text: 'two thirds, then.' })
  })

  it('lets a message wait while Claude works, and stops it', async () => {
    await call(`/terminals/${SUITE}/messages`, { text: 'Then write it up.' })
    expect(await said(SUITE)).toContainEqual({ kind: 'queued', on: true, text: 'Then write it up.' })
    expect((await call(`/terminals/${SUITE}/stop`, {})).status).toBe(200)
    expect(await state(SUITE)).toBe('idle')
    expect(await said(SUITE)).toContainEqual(expect.objectContaining({ kind: 'notice', source: 'interrupted' }))
  })

  it('sends one after the other', async () => {
    const all = await Promise.all(['first '.repeat(90), 'second '.repeat(90)].map((text) => call(`/terminals/${SUITE}/messages`, { text })))
    expect(all.map((r) => r.status)).toEqual([202, 202])
    expect((await said(SUITE)).flatMap((e) => (e.kind === 'queued' && e.on ? [e.text] : []))).toEqual(['first '.repeat(90).trim(), 'second '.repeat(90).trim()])
  })

  it('tells whoever watches as soon as a session starts to work and gets done', async () => {
    const stream = await app.request(`/api/claude/transcripts/${DOCS}/stream`)
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
    let text = ''
    const states = () => [...text.matchAll(/event: terminals\ndata: (.*)\n/g)].map((m) => (JSON.parse(m[1]) as TerminalSession[]).find((t) => t.id === DOCS)?.state)
    const until = async (done: () => boolean) => {
      while (!done()) text += (await reader.read()).value ?? ''
    }
    await call(`/terminals/${DOCS}/messages`, { text: 'Fix the links, too.' })
    await until(() => states().at(-1) === 'working')
    await until(() => states().at(-1) === 'idle')
    expect(text).toContain('Done, in this terminal.')
    await reader.cancel()
  })

  it('says how much fits into the context of the model that answered last', async () => {
    expect((await call(`/terminals/${DOCS}/context-window`)).body).toEqual({ maxTokens: 1_000_000 })
    expect((await call('/terminals/11111111-2222-4333-8444-555555555555/context-window')).body).toEqual({ maxTokens: null })
  })

  it('changes model and effort of the one session, also while Claude works', async () => {
    const picked = async (id: string) => (await said(id)).filter((e) => e.kind === 'picked').at(-1)
    expect((await call(`/terminals/${DOCS}/models`)).body).toEqual([{ value: 'opus', displayName: 'Opus 5.5', description: '' }])
    expect(await call(`/terminals/${DOCS}/model`, { model: 'Sonnet 5.5', effort: 'low' })).toMatchObject({ status: 200 })
    expect(await picked(DOCS)).toEqual({ kind: 'picked', model: 'Sonnet 5.5', effort: 'low' })
    await call(`/terminals/${DOCS}/messages`, { text: 'Go on.' })
    await expect.poll(() => picked(DOCS), { timeout: 4000 }).toEqual({ kind: 'picked' })
    expect((await said(DOCS)).filter((e) => e.kind === 'model').at(-1)).toEqual({ kind: 'model', model: 'claude-sonnet-5-5' })

    // nothing is written down then: it's known here all the same
    expect(await state(SUITE)).toBe('working')
    expect((await call(`/terminals/${SUITE}/model`, { model: 'Opus 4.8' })).status).toBe(200)
    expect(await picked(SUITE)).toEqual({ kind: 'picked', model: 'Opus 4.8', effort: 'high' })
    expect(await state(SUITE)).toBe('working')

    expect(await call(`/terminals/${DOCS}/model`, { model: 'Fable 9' })).toMatchObject({ status: 409, body: { error: 'Nothing was changed: Fable 9 isn’t in the list there.' } })
    expect((await screen(DOCS)).ready).toBe(true)
    expect(await call(`/terminals/${OUTSIDE}/model`, { model: 'Sonnet 5.5' })).toMatchObject({ status: 409 })
    for (const body of [{}, { model: '' }, { model: 5 }, { effort: 'hardest' }]) expect((await call(`/terminals/${DOCS}/model`, body)).status).toBe(400)
  })

  it('changes the permission mode of the one session, but never to one without checks', async () => {
    expect(await call(`/terminals/${DOCS}/mode`, { mode: 'auto' })).toMatchObject({ status: 200, body: { ready: true, mode: 'auto' } })
    expect((await screen(DOCS)).mode).toBe('auto')
    expect(await call(`/terminals/${DOCS}/mode`, { mode: 'plan' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('doesn’t offer plan mode') as string } })
    expect(await screen(DOCS)).toMatchObject({ mode: 'auto', lacks: ['plan'] })
    // another model may have it
    await call(`/terminals/${DOCS}/model`, { model: 'Haiku 4.5' })
    expect((await screen(DOCS)).lacks).toBe(undefined)
    for (const mode of ['bypassPermissions', 'dontAsk', 'full-access', 5, undefined]) expect((await call(`/terminals/${DOCS}/mode`, { mode })).status).toBe(400)
    expect((await call(`/terminals/${OUTSIDE}/mode`, { mode: 'auto' })).status).toBe(409)
  })

  it('says why it can’t', async () => {
    expect(await call(`/terminals/${OUTSIDE}/messages`, { text: 'hello' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('doesn’t run in tmux') } })
    expect(await call(`/terminals/11111111-2222-4333-8444-555555555555/screen`)).toMatchObject({ status: 200, body: { ready: false, blocked: expect.stringContaining('isn’t running') } })
    expect(await call(`/terminals/${DOCS}/messages`, { text: 'a'.repeat(20_001) })).toMatchObject({ status: 400, body: { error: expect.stringContaining('20,000 characters') } })
    expect(await call(`/terminals/${DOCS}/messages`, { text: ' ' })).toMatchObject({ status: 400 })
  })

  it('names a session where it runs, and one that ended in its transcript', async () => {
    const titles = async () => Object.fromEntries((await call<TerminalSession[]>('/terminals')).body.map((t) => [t.id, t.title]))
    expect((await call(`/names/${DOCS}`, { title: '  Install \n guide ' })).status).toBe(200)
    expect((await titles())[DOCS]).toBe('Install guide')
    // outside tmux nothing can be typed
    expect((await call(`/names/${OUTSIDE}`, { title: 'x' })).status).toBe(409)
    expect((await titles())[OUTSIDE]).toBe('log-rotation')
    for (const title of ['', ' ', 'x'.repeat(101), 7]) expect((await call(`/names/${DOCS}`, { title })).status).toBe(400)
    expect((await call('/names/7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0fff', { title: 'x' })).status).toBe(404)

    const past = '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0b01'
    const file = terminals.transcriptFile(past)!
    const before = statSync(file).mtimeMs
    expect((await call(`/names/${past}`, { title: 'Switch update' })).status).toBe(200)
    expect(statSync(file).mtimeMs).toBeCloseTo(before, -1)
    expect(readFileSync(file, 'utf8').trim().split('\n').at(-1)).toBe(JSON.stringify({ type: 'custom-title', customTitle: 'Switch update', sessionId: past }))
  })

  it('names one of its own here and in its transcript', async () => {
    const { id } = store.create({ cwd: '/' })
    expect((await call(`/names/${id}`, { title: 'Mine' })).status).toBe(200)
    expect((await call<SessionSummary[]>('/sessions')).body.find((s) => s.id === id)?.title).toBe('Mine')
  })
})
