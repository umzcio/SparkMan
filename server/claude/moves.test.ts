// @vitest-environment node
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EventEnvelope, SessionDetail, SessionSummary, TerminalSession } from '../../src/host-sessions/protocol.ts'
import { createApp } from '../app.ts'
import { SessionStore } from '../host-sessions/store.ts'
import { createProfiles } from './profiles.ts'
import { keepApart, Terminals } from './terminals.ts'
import type { QueryFn } from './types.ts'

const DOCS = '11111111-2222-4333-8444-555555555555'
const FOLDER = '-srv-docs'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let n = 0
const uid = () => `u${++n}`
const user = (text: string, uuid = uid()) => ({ type: 'user', uuid, message: { role: 'user', content: text } })
const bot = (text: string, more: object = {}) => ({ type: 'assistant', uuid: uid(), message: { id: uid(), model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }] }, ...more })
const texts = (events: EventEnvelope[]) => events.flatMap(({ event: e }) => (e.kind === 'user' || e.kind === 'assistant_text' ? [e.text] : e.kind === 'notice' ? [`(${e.text})`] : []))

/**
 * A session must never be written by two processes, and nothing said in it may get lost, wherever it runs: the real
 * routes and files, with processes and a tmux that only exist here.
 */
describe('sessions that move between a terminal and here', () => {
  let home: string
  let store: SessionStore
  let terminals: Terminals
  let app: ReturnType<typeof createApp>
  /** processes in terminals */
  let alive: Set<number>
  /** processes started here, and what each was told */
  let here: { id: string; open: boolean; got: string[] }[]
  let typed: string[]
  let endAfterMs: number
  let onEnter: () => void
  let program: string
  let stopWatching: () => void
  /** what the process here says it runs in the background, on the next message */
  let background: boolean

  const say = (id: string, entrypoint: string, ...lines: object[]) => {
    // nobody opens a terminal and says something there within the millisecond of the last answer
    if (entrypoint === 'cli') for (const t = Date.now(); Date.now() === t; );
    appendFileSync(path.join(home, '.claude/projects', FOLDER, `${id}.jsonl`), lines.map((l) => `${JSON.stringify({ timestamp: new Date().toISOString(), entrypoint, ...l })}\n`).join(''))
  }
  const terminal = (pid: number, id: string, more: object = {}, dir = '.claude') => {
    mkdirSync(path.join(home, dir, 'sessions'), { recursive: true })
    writeFileSync(path.join(home, dir, 'sessions', `${pid}.json`), JSON.stringify({ pid, procStart: '7', sessionId: id, cwd: '/srv/docs', startedAt: Date.now(), entrypoint: 'cli', kind: 'interactive', name: 'docs', status: 'idle', ...more }))
    alive.add(pid)
  }
  const call = async <T = { error?: string }>(url: string, body?: unknown) => {
    const r = await app.request(`/api/claude${url}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, body: (await r.json()) as T }
  }
  const chat = async (id: string) => texts((await call<SessionDetail>(`/sessions/${id}`)).body.events)
  /** a session here with one answer in it; its process stays open */
  const begin = async () => {
    const { id } = store.create({ cwd: '/srv/docs' })
    await send(id, 'first')
    return id
  }
  const send = async (id: string, text: string) => {
    const r = await call(`/sessions/${id}/messages`, { text })
    if (r.status === 202) await expect.poll(() => store.get(id)?.summary.state).toBe('idle')
    return r.status
  }

  const queryFn = (({ prompt, options }: { prompt: AsyncIterable<{ uuid: string; message: { content: string } }>; options: { resume?: string; sessionId?: string; cwd: string } }) => {
    const p = { id: options.resume ?? options.sessionId ?? '', open: true, got: [] as string[] }
    here.push(p)
    let stop = () => undefined as void
    const stopped = new Promise<void>((r) => (stop = r))
    const run = (async function* () {
      const it = prompt[Symbol.asyncIterator]()
      for (;;) {
        const next = await Promise.race([it.next(), stopped.then(() => ({ done: true as const, value: undefined }))])
        if (next.done) break
        const text = next.value.message.content
        p.got.push(text)
        const answer = `answer to ${text}`
        const common = { session_id: p.id, parent_tool_use_id: null }
        say(p.id, 'sdk-ts', user(text, next.value.uuid))
        yield { ...common, uuid: uid(), type: 'system', subtype: 'init', model: 'claude-opus-5-5', cwd: options.cwd, permissionMode: 'default', tools: [], skills: [], slash_commands: [], claude_code_version: '1' }
        say(p.id, 'sdk-ts', bot(answer))
        yield { ...common, uuid: uid(), type: 'assistant', message: { id: uid(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: answer }] } }
        if (background) yield { ...common, uuid: uid(), type: 'system', subtype: 'task_started', task_id: 't1', description: 'a long one' }
        yield { ...common, uuid: uid(), type: 'result', subtype: 'success', is_error: false, duration_ms: 1, num_turns: 1, total_cost_usd: 0.1, usage: {} }
      }
      p.open = false
    })()
    return Object.assign(run, { close: () => ((p.open = false), stop()), interrupt: async () => undefined, setPermissionMode: async () => undefined, supportedCommands: async () => [], initializationResult: async () => ({ commands: [], agents: [], models: [], account: {} }) })
  }) as unknown as QueryFn

  const start = () => {
    const profiles = createProfiles({ home, env: {} })
    // a move that is still finishing when a test ends must not reach into the next one
    const own = new SessionStore({ dir: path.join(home, 'data'), queryFn, defaultCwd: '/srv/docs', profiles })
    store = own
    terminals = new Terminals({
      profiles,
      pollMs: 10,
      endTries: 3,
      startTries: 3,
      onTaking: (s) => own.expect(s),
      onTaken: (s) => void own.adopt(s),
      onStarted: (id) => own.started(id),
      host: {
        inFront: () => true,
        started: () => '1',
        shell: () => null,
        alive: (pid, startedAs) => alive.has(pid) && startedAs === '7',
        args: () => ['claude'],
        configDir: () => path.join(home, '.claude-work'),
        end: (pid) => {
          // as the real one: the file goes first, the process a moment later
          rmSync(path.join(home, '.claude/sessions', `${pid}.json`), { force: true })
          setTimeout(() => alive.delete(pid), endAfterMs)
        },
        tmux: async (args) => {
          if (args[0] === 'list-sessions') return 'main'
          if (args[0] === 'new-session') return '%9'
          if (args[0] === 'display-message') return args.at(-1) === '#{pane_current_command}' ? program : ''
          if (args.includes('-l')) typed.push(args.at(-1) ?? '')
          if (args.at(-1) === 'Enter') onEnter()
          return ''
        },
      },
    })
    stopWatching = keepApart(store, terminals, 20)
    app = createApp({ store, claudeProfiles: profiles, terminals, allowedUsers: [], fake: true, defaultCwd: '/srv/docs', isLoopback: () => true })
  }

  const stop = () => {
    stopWatching()
    terminals.close()
    store.closeAll()
  }
  const restart = () => {
    stop()
    start()
  }

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'moves-'))
    for (const dir of [`.claude/projects/${FOLDER}`, '.claude-work']) mkdirSync(path.join(home, dir), { recursive: true })
    for (const f of ['.claude.json', '.claude-work/.claude.json']) writeFileSync(path.join(home, f), JSON.stringify({ oauthAccount: { emailAddress: 'ops@example.com' } }))
    alive = new Set()
    here = []
    typed = []
    endAfterMs = 20
    onEnter = () => undefined
    program = 'bash'
    background = false
    start()
  })
  afterEach(() => {
    stop()
    rmSync(home, { recursive: true, force: true })
  })

  it('ends its own process when somebody goes on by hand in a terminal, and has it all afterwards', async () => {
    const id = await begin()
    terminal(1, id)
    expect((await call<SessionSummary[]>('/sessions')).body).toEqual([])
    expect(here.map((p) => p.open)).toEqual([false])
    say(id, 'cli', user('in the terminal'), bot('answered there'))
    expect(await send(id, 'too early')).toBe(409)
    alive.delete(1)
    expect(await chat(id)).toEqual(['first', 'answer to first', 'in the terminal', 'answered there', '(Taken over from the terminal)'])
    expect(await send(id, 'next')).toBe(202)
    expect(here).toHaveLength(2)
    expect(here[1]).toMatchObject({ id, got: ['next'] })
  })

  it('notices what was said in a terminal when nobody looked at the time', async () => {
    const id = await begin()
    terminal(1, id)
    say(id, 'cli', user('in the terminal'), bot('answered there'))
    alive.delete(1)
    // the process from before is still open and knows nothing of it
    expect(await send(id, 'next')).toBe(202)
    expect(here.map((p) => p.got)).toEqual([['first'], ['next']])
    expect(here[0].open).toBe(false)
    const said = ['first', 'answer to first', 'in the terminal', 'answered there', '(Taken over from the terminal)', 'next', 'answer to next']
    expect(await chat(id)).toEqual(said)
    // and only once, also when it ended with something that isn't a message
    say(id, 'cli', user('more'), user('[Request interrupted by user]'))
    const more = [...said, 'more', '(Interrupted)', '(Taken over from the terminal)']
    expect(await chat(id)).toEqual(more)
    expect(await chat(id)).toEqual(more)
    restart()
    expect(await chat(id)).toEqual(more)
  })

  it('lets nobody in while a session is on its way to tmux', async () => {
    const id = await begin()
    onEnter = () => void setTimeout(() => terminal(2, id), 150)
    const moving = call(`/sessions/${id}/terminal`, {})
    await sleep(60)
    expect(await send(id, 'meanwhile')).toBe(409)
    expect((await call(`/sessions/${id}/terminal`, {})).status).toBe(409)
    expect((await moving).status).toBe(200)
    expect(typed).toEqual([`claude --resume ${id} --permission-mode manual`])
    expect(here).toHaveLength(1)
    expect(here[0].open).toBe(false)
  })

  it('stays locked when tmux takes too long, until the window is back at a prompt', async () => {
    const id = await begin()
    onEnter = () => (program = 'claude')
    const late = await call(`/sessions/${id}/terminal`, {})
    expect(late).toMatchObject({ status: 409, body: { error: expect.stringContaining('hasn’t started in tmux') } })
    expect(await send(id, 'meanwhile')).toBe(409)
    expect((await call(`/sessions/${id}/terminal`, {})).status).toBe(409)
    expect(typed).toHaveLength(1)
    program = 'bash'
    expect(await send(id, 'next')).toBe(202)
    expect(await chat(id)).toEqual(['first', 'answer to first', 'next', 'answer to next'])
  })

  it('counts a session as the terminal’s until its process is gone, and no longer than that', async () => {
    const id = await begin()
    onEnter = () => (program = 'claude')
    await call(`/sessions/${id}/terminal`, {})
    // it asked something there first, and starts late
    terminal(2, id)
    expect((await call<TerminalSession[]>('/terminals')).body.map((t) => t.id)).toEqual([id])
    expect(await send(id, 'meanwhile')).toBe(409)
    rmSync(path.join(home, '.claude/sessions/2.json'))
    expect(await send(id, 'it is still writing')).toBe(409)
    alive.delete(2)
    expect(await send(id, 'next')).toBe(202)
    // a process that went on with another conversation has let go of this one
    terminal(3, id)
    expect(await send(id, 'x')).toBe(409)
    terminal(3, DOCS)
    expect(await send(id, 'and on')).toBe(202)
  })

  it('doesn’t stay locked after a late start is over, whatever is in the window then', async () => {
    const id = await begin()
    onEnter = () => (program = 'claude')
    await call(`/sessions/${id}/terminal`, {})
    terminal(2, id)
    // only the list was looked at
    await call('/terminals')
    alive.delete(2)
    program = 'vim'
    expect(await send(id, 'next')).toBe(202)
    // the same when somebody answered no, and started something else there
    await call(`/sessions/${id}/terminal`, {})
    expect(await send(id, 'x')).toBe(409)
    program = 'claude'
    terminal(3, DOCS, { tmux: 'main:@1.%9' })
    expect(await send(id, 'and on')).toBe(202)
  })

  it('keeps the lock over a restart while tmux still asks something', async () => {
    const id = await begin()
    onEnter = () => (program = 'claude')
    await call(`/sessions/${id}/terminal`, {})
    restart()
    expect(await send(id, 'x')).toBe(409)
    terminal(2, id)
    expect(await send(id, 'x')).toBe(409)
    alive.delete(2)
    program = 'vim'
    expect(await send(id, 'next')).toBe(202)
    restart()
    expect(await send(id, 'and on')).toBe(202)
  })

  it('leaves no process beside one in a terminal when nobody has the page open', async () => {
    const id = await begin()
    terminal(2, id)
    await expect.poll(() => here[0].open).toBe(false)
  })

  it('gives no command while something runs in the background', async () => {
    background = true
    const id = await begin()
    expect(store.activity(id).tasks).toBe(1)
    for (const body of [undefined, {}]) expect(await call(`/sessions/${id}/terminal`, body)).toMatchObject({ status: 409, body: { error: expect.stringContaining('background task') } })
  })

  it('gives no command for a session at work, or a fork nothing was said in', async () => {
    const id = await begin()
    const at = store.get(id)!.allEvents().flatMap(({ event: e }) => (e.kind === 'checkpoint' ? [e.assistantUuid] : []))[0]
    const fork = store.fork(id, at)
    for (const body of [undefined, {}]) expect((await call(`/sessions/${fork.id}/terminal`, body)).status).toBe(409)
    expect((await call<{ command: string }>(`/sessions/${id}/terminal`)).body.command).toBe(`cd '/srv/docs' && claude --resume ${id}`)
    store.get(id)!.summary.state = 'running'
    for (const body of [undefined, {}]) expect((await call(`/sessions/${id}/terminal`, body)).status).toBe(409)
    expect(typed).toEqual([])
  })

  it('keeps a session in sight when its process is slow to end', async () => {
    say(DOCS, 'cli', user('hello'), bot('hi'))
    terminal(3, DOCS)
    endAfterMs = 600
    expect((await call(`/terminals/${DOCS}/take`, { wait: false })).status).toBe(500)
    // not gone yet: still the terminal's, though its file is
    expect((await call<TerminalSession[]>('/terminals')).body.map((t) => t.id)).toEqual([DOCS])
    expect((await call(`/sessions/${DOCS}`)).status).toBe(409)
    await expect.poll(() => alive.size).toBe(0)
    expect((await call('/terminals')).body).toEqual([])
    expect((await call<SessionSummary[]>('/sessions')).body.map((s) => s.title)).toEqual(['docs'])
    expect(await chat(DOCS)).toEqual(['hello', 'hi', '(Taken over from the terminal)'])
  })

  it('finds a session again when SparkMan restarts while it moves', async () => {
    say(DOCS, 'cli', user('hello'), bot('hi'))
    store.expect({ id: DOCS, title: 'docs', profile: 'claude', cwd: '/srv/docs' })
    restart()
    expect((await call<SessionSummary[]>('/sessions')).body.map((s) => s.id)).toEqual([DOCS])
    expect(await chat(DOCS)).toEqual(['hello', 'hi', '(Taken over from the terminal)'])
  })

  it('doesn’t start a process for a message that arrives after its session went to a terminal', async () => {
    const id = await begin()
    const text = JSON.stringify({ text: 'large' })
    const body = new ReadableStream({
      start: (c) => c.enqueue(new TextEncoder().encode(text.slice(0, 5))),
      pull: async (c) => {
        await sleep(30)
        terminal(4, id)
        c.enqueue(new TextEncoder().encode(text.slice(5)))
        c.close()
      },
    })
    const r = await app.request(`/api/claude/sessions/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' } as RequestInit)
    expect(r.status).toBe(409)
    expect(here.map((p) => p.got)).toEqual([['first']])
    // nor does one that was closed under somebody's hands; one no terminal has, or the regular look at them may close it first
    const other = await begin()
    const old = store.get(other)!
    store.leave(other)
    expect(() => old.send('late')).toThrow('being moved')
  })

  it('brings a page that was left open back, with what it missed', async () => {
    const id = await begin()
    const read = async (after: number) => {
      const res = await app.request(`/api/claude/sessions/${id}/stream`, { headers: { 'last-event-id': String(after) } })
      return res.text()
    }
    const last = () => store.get(id)!.allEvents().at(-1)!.seq
    const before = last()
    const open = read(before)
    await sleep(20)
    terminal(5, id)
    await call('/sessions')
    // the stream ends, and tells the browser to ask again soon
    expect(await open).toContain('retry: 500')
    const waiting = read(before)
    say(id, 'cli', user('in the terminal'), bot('answered there'))
    alive.delete(5)
    expect(await waiting).toContain('retry: 500')
    const again = await app.request(`/api/claude/sessions/${id}/stream`, { headers: { 'last-event-id': String(before) } })
    const reader = again.body!.getReader()
    let got = ''
    while (!got.includes('Taken over')) got += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    expect(got).toContain('answered there')
    expect(got).not.toContain('answer to first')
    expect(got).toContain(`id: ${before + 1}\n`)
  })

  it('keeps the log and the title it had, however short the part is that can be read of the transcript', async () => {
    const id = await begin()
    for (const text of ['second', 'third']) await send(id, text)
    const title = store.get(id)!.summary.title
    terminal(6, id, { name: 'a name in the terminal' })
    await call('/sessions')
    // of a long one only the end is read
    restart()
    writeFileSync(path.join(home, '.claude/projects', FOLDER, `${id}.jsonl`), '')
    say(id, 'cli', user('fourth'), bot('answered there'))
    await call(`/terminals/${id}/take`, { wait: false })
    expect(await chat(id)).toEqual(['first', 'answer to first', 'second', 'answer to second', 'third', 'answer to third', 'fourth', 'answered there', '(Taken over from the terminal)'])
    expect(store.get(id)!.summary.title).toBe(title)
  })

  it('waits while Claude waits for an answer, but not for a subagent that failed', async () => {
    say(DOCS, 'cli', user('hello'))
    terminal(7, DOCS, { status: 'waiting', waitingFor: 'permission prompt' })
    expect((await call<TerminalSession[]>('/terminals')).body[0].state).toBe('waiting')
    await call(`/terminals/${DOCS}/take`, { wait: true })
    await sleep(50)
    expect(alive.has(7)).toBe(true)
    const agents = path.join(home, '.claude/projects', FOLDER, DOCS, 'subagents')
    mkdirSync(agents, { recursive: true })
    writeFileSync(path.join(agents, 'agent-a.meta.json'), JSON.stringify({ description: 'Look' }))
    writeFileSync(path.join(agents, 'agent-a.jsonl'), `${JSON.stringify({ ...bot('API Error', { isApiErrorMessage: true }) })}\n`)
    terminal(7, DOCS)
    await expect.poll(() => store.has(DOCS)).toBe(true)
    await expect.poll(() => store.list()[0].inTerminal).toBeUndefined()
    expect(alive.size).toBe(0)
  })

  it('still brings one here that ended by itself while somebody waited for it', async () => {
    say(DOCS, 'cli', user('hello'), bot('hi'))
    terminal(8, DOCS, { status: 'busy' })
    await call(`/terminals/${DOCS}/take`, { wait: true })
    alive.delete(8)
    await expect.poll(async () => (await call<SessionSummary[]>('/sessions')).body.map((s) => s.id)).toEqual([DOCS])
    expect(await chat(DOCS)).toEqual(['hello', 'hi', '(Taken over from the terminal)'])
  })

  it('lets go of one whose process went on with another conversation', async () => {
    say(DOCS, 'cli', user('hello'), bot('hi'))
    terminal(8, DOCS, { status: 'shell' })
    await call(`/terminals/${DOCS}/take`, { wait: true })
    terminal(8, '11111111-2222-4333-8444-666666666666', { status: 'busy' })
    await sleep(60)
    expect(alive.has(8)).toBe(true)
    expect(store.has(DOCS)).toBe(false)
  })

  it('says why one that runs in the background can’t go on here', async () => {
    const id = await begin()
    terminal(9, id, { kind: 'bg' })
    expect((await call(`/sessions/${id}`)).body.error).toContain('runs in the background')
  })

  it('leaves alone what isn’t a person’s session, or can’t be told from another process', async () => {
    say(DOCS, 'cli', user('hello'), bot('hi'))
    terminal(9, DOCS, { kind: 'bg' })
    expect((await call('/terminals')).body).toEqual([])
    expect((await call(`/terminals/${DOCS}/take`, { wait: false })).status).toBe(409)
    terminal(9, DOCS, { procStart: undefined })
    expect((await call(`/terminals/${DOCS}/take`, { wait: false })).status).toBe(409)
    expect(alive.has(9)).toBe(true)
  })

  it('knows the login of a session when two keep their session files in one folder', async () => {
    say(DOCS, 'cli', user('hello'))
    terminal(10, DOCS)
    expect((await call<TerminalSession[]>('/terminals')).body[0].profile).toBe('claude')
    symlinkSync(path.join(home, '.claude/sessions'), path.join(home, '.claude-work/sessions'))
    expect((await call<TerminalSession[]>('/terminals')).body[0].profile).toBe('claude-work')
  })
})
