// @vitest-environment node
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, SessionSummary, SubagentInfo } from '../../src/host-sessions/protocol.ts'
import type { Terminals } from '../claude/terminals.ts'
import { Notices, type NoticeEvent } from './notices.ts'
import { ownSessions, watchTerminals } from './sessions.ts'
import { NoticeStore } from './store.ts'

let dir: string
let now: number
let notices: Notices
let heard: NoticeEvent[]
const told = () => heard.flatMap((e) => (e.type === 'notice' ? [`${e.notice.kind}: ${e.notice.title}: ${e.notice.body}`] : []))
const gone = () => heard.filter((e) => e.type === 'gone').length

const listen = () => {
  notices = new Notices(new NoticeStore(path.join(dir, 'notices.json'), () => now))
  heard = []
  notices.subscribe((e) => heard.push(e))
}
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'notices-'))
  now = 1_800_000_000_000
  listen()
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe('sessions in terminals', () => {
  type State = ReturnType<Terminals['states']>[number]
  const ID = '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a01'
  let state: State
  let subagents: number
  let looks: Array<ReturnType<typeof watchTerminals>> = []
  const file = () => path.join(dir, `${ID}.jsonl`)
  const write = (...lines: object[]) => appendFileSync(file(), lines.map((l) => `${JSON.stringify({ timestamp: new Date(now).toISOString(), entrypoint: 'cli', ...l })}\n`).join(''))
  const person = (text: string) => ({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } })
  const says = (text: string) => ({ type: 'assistant', message: { id: 'm', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } })
  const calls = (id: string, name: string, input: object) => ({ type: 'assistant', message: { id: 'm', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id, name, input }] } })
  const ended = { type: 'system', subtype: 'turn_duration', durationMs: 1000 }
  const jobEnded = { type: 'user', message: { role: 'user', content: '<task-notification><summary>Deploy ended</summary></task-notification>' } }
  const failed = (text: string) => ({ ...says(text), isApiErrorMessage: true })
  const watch = () => {
    const w = watchTerminals(
      { states: () => [state], transcriptFile: () => file(), subagents: () => Array.from({ length: subagents }, (): SubagentInfo => ({ id: 'a', name: 'a', type: 'a', startedAt: 0, lastAt: 0, state: 'running' })) },
      notices,
      { everyMs: 1_000_000, now: () => now },
    )
    looks.push(w)
    return w
  }
  const turn = (to: State['state']) => {
    now += 1000
    state = { ...state, state: to, since: now }
  }

  beforeEach(() => {
    state = { id: ID, title: 'docs', state: 'idle', since: now - 60_000, startedAt: now - 3_600_000 }
    subagents = 0
    writeFileSync(file(), '')
  })
  afterEach(() => {
    for (const w of looks) w.stop()
    looks = []
  })

  it('ring when a person is answered, and are silent about what was there before and what Claude does by itself', async () => {
    now -= 3_600_000
    write(person('An old question'), says('An old answer'), ended)
    now += 3_600_000
    const w = watch()
    await w.look()
    write(person('Shorten the guide.'), says('On it.'))
    turn('working')
    await w.look()
    expect(told()).toEqual([])
    write(says('It’s down to **9** steps.'), ended)
    turn('idle')
    await w.look()
    expect(told()).toEqual(['answer: docs answered: It’s down to 9 steps.'])
    now += 60_000
    write(jobEnded, says('The nightly job ended.'), ended)
    await w.look()
    expect(told()).toHaveLength(1)
    // the next message takes it back
    write(person('Thanks. And the index?'))
    await w.look()
    expect(gone()).toBe(1)
  })

  it('ring again when what was started for the answer is done', async () => {
    const w = watch()
    await w.look()
    write(person('Put it live.'), says('It goes live at 4:30 PM.'), ended)
    turn('background')
    await w.look()
    turn('working')
    write(jobEnded, says('Halfway there.'), ended)
    turn('idle')
    subagents = 1
    await w.look()
    subagents = 0
    turn('working')
    write(jobEnded, says('It’s live.'), ended)
    // its state still says it works, from before that turn ended
    now += 1000
    await w.look()
    expect(told()).toHaveLength(1)
    turn('idle')
    await w.look()
    expect(told()).toEqual(['answer: docs answered: It goes live at 4:30 PM.', 'answer: docs answered: It’s live.'])
  })

  it('ring when they wait for an answer, after a moment, once', async () => {
    const w = watch()
    write(person('Build them.'), calls('t1', 'Bash', { command: 'make docs', description: 'Build the docs' }))
    turn('waiting')
    await w.look()
    expect(told()).toEqual([])
    now += 3000
    await w.look()
    await w.look()
    expect(told()).toEqual(['asks: docs needs you: Wants your OK: Build the docs'])
    turn('working')
    await w.look()
    expect(gone()).toBe(1)
    write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }, calls('t2', 'AskUserQuestion', { questions: [{ question: 'Which one?' }] }))
    turn('waiting')
    now += 3000
    await w.look()
    expect(told().at(-1)).toBe('asks: docs needs you: Which one?')
  })

  it('ring when an error ended them, whether or not Claude Code wrote down the end', async () => {
    const w = watch()
    turn('working')
    write(jobEnded, failed('Login expired · Please run /login'))
    await w.look()
    // it may still get past it
    expect(told()).toEqual([])
    turn('idle')
    await w.look()
    await w.look()
    expect(told()).toEqual(['failed: docs stopped with an error: Login expired · Please run /login'])
  })

  it('tell what happened during a restart, and not what was told before it', async () => {
    const w = watch()
    await w.look()
    write(person('One?'), says('One.'), ended)
    turn('idle')
    await w.look()
    expect(told()).toHaveLength(1)
    w.stop()
    listen()
    await watch().look()
    expect(told()).toEqual([])
    now += 1000
    write(person('Two?'), says('Two.'), ended)
    listen()
    await watch().look()
    expect(told()).toEqual(['answer: docs answered: Two.'])
  })

  it('are read a piece at a time, also one that begins in the middle of a line', async () => {
    write({ type: 'user', message: { role: 'user', content: 'x'.repeat(1_200_000) } })
    const w = watch()
    await w.look()
    const [first, second] = [JSON.stringify({ timestamp: new Date(now).toISOString(), ...person('Go.') }), JSON.stringify({ timestamp: new Date(now).toISOString(), ...says('Gone.') })]
    appendFileSync(file(), `${first}\n${second.slice(0, 40)}`)
    await w.look()
    appendFileSync(file(), `${second.slice(40)}\n`)
    write(ended)
    await w.look()
    expect(told()).toEqual(['answer: docs answered: Gone.'])
  })
})

describe('sessions in SparkMan', () => {
  const s = { id: 'own-1', title: 'New session' } as SessionSummary
  let tasks: number
  const start = () => {
    tasks = 0
    const on = ownSessions('/claude', notices, () => tasks)
    let seq = 0
    return (...events: AgentEvent[]) => events.forEach((event) => on(s, { seq: ++seq, ts: now, event }))
  }
  const says = (text: string): AgentEvent => ({ kind: 'assistant_text', messageId: 'm', text })
  const ended: AgentEvent = { kind: 'turn_end', costUsd: 0, durationMs: 1, isError: false, numTurns: 1 }
  const idle: AgentEvent = { kind: 'status', state: 'idle' }

  it('ring for an answer, and once more when its background work is done', () => {
    const on = start()
    tasks = 1
    on({ kind: 'user', text: 'Go' }, says('It runs.'), ended, idle)
    tasks = 0
    on(says('It’s done.'), ended, idle)
    on(says('Anything else?'), ended, idle)
    expect(told()).toEqual(['answer: New session answered: It runs.', 'answer: New session answered: It’s done.'])
  })

  it('ring for a question that isn’t answered at once', () => {
    vi.useFakeTimers()
    const on = start()
    const ask = (requestId: string): AgentEvent => ({ kind: 'permission_request', requestId, toolUseId: 't', toolName: 'Bash', input: { command: 'ls' } })
    on(ask('r1'))
    vi.advanceTimersByTime(1000)
    on({ kind: 'permission_resolved', requestId: 'r1', behavior: 'allow' })
    vi.advanceTimersByTime(5000)
    expect(heard).toEqual([])
    on(ask('r2'))
    vi.advanceTimersByTime(3000)
    expect(told()).toHaveLength(1)
    expect(told()[0]).toMatch(/^asks: New session needs you: Wants your OK: /)
    on({ kind: 'permission_resolved', requestId: 'r2', behavior: 'allow' })
    expect(gone()).toBe(1)
  })

  it('ring when their process dies, which ends no turn', () => {
    const on = start()
    on({ kind: 'user', text: 'Go' }, { kind: 'error', message: 'Claude Code process exited with code 1' }, idle)
    expect(told()).toEqual(['failed: New session stopped with an error: Claude Code process exited with code 1'])
  })
})
