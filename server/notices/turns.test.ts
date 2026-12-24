// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import { Turns } from './turns.ts'

const user: AgentEvent = { kind: 'user', text: 'Do it' }
const says = (text: string): AgentEvent => ({ kind: 'assistant_text', messageId: 'm', text })
const end = (more: Partial<Extract<AgentEvent, { kind: 'turn_end' }>> = {}): AgentEvent => ({ kind: 'turn_end', costUsd: 0, durationMs: 1, isError: false, numTurns: 1, ...more })
const api = (text: string): AgentEvent => ({ kind: 'notice', level: 'warning', source: 'api', text })

/** What came of these, without the notes that a person wrote. */
const run = (t: Turns, ...events: AgentEvent[]) => events.map((e) => t.next(e)).filter((n) => n !== null && n !== 'wrote')

describe('which turns are worth a call', () => {
  it('is the one that answers a person, with the last thing it said', () => {
    const t = new Turns()
    expect(t.next(user)).toBe('wrote')
    expect(run(t, says('Let me look.'), says('It is done.'), end())).toEqual([{ kind: 'answer', text: 'It is done.' }])
  })

  it('is none of those Claude begins by itself', () => {
    const t = new Turns()
    run(t, user, says('Done.'), end())
    t.settled('nothing')
    expect(run(t, says('A job ended.'), end())).toEqual([])
    expect(t.settled('nothing')).toBeNull()
  })

  it('is also the one after which nothing it started for the answer runs any more, once', () => {
    const t = new Turns()
    run(t, user, says('I’ll tell you when it’s live.'), end())
    expect(t.settled('running')).toBeNull()
    expect(run(t, says('Half of it is done.'), end())).toEqual([])
    expect(t.settled('running')).toBeNull()
    expect(run(t, says('It is live.'), end())).toEqual([])
    expect(t.settled('nothing')).toEqual({ kind: 'answer', text: 'It is live.' })
    run(t, says('Something else ended.'), end())
    expect(t.settled('nothing')).toBeNull()
  })

  it('is not one without a word, or one that somebody stopped', () => {
    expect(run(new Turns(), user, end())).toEqual([])
    const t = new Turns()
    expect(run(t, user, says('I’ll begin.'), { kind: 'notice', level: 'info', source: 'interrupted', text: 'Interrupted' }, end())).toEqual([])
    expect(run(t, user, says('I’ll begin.'), end({ isError: true, stopped: true }))).toEqual([])
  })

  it('is one that failed, whoever began it, but only until something works again', () => {
    const t = new Turns()
    expect(run(t, { kind: 'error', message: 'Turn ended: error_max_turns' }, end({ isError: true }))).toEqual([{ kind: 'failed', text: 'Turn ended: error_max_turns' }])
    expect(run(t, api('Usage limit reached'), end())).toEqual([])
    run(t, says('Back to work.'), end())
    expect(run(t, api('Usage limit reached'), end())).toEqual([{ kind: 'failed', text: 'Usage limit reached' }])
  })

  it('takes an error for the end when nothing follows it', () => {
    const t = new Turns()
    run(t, user, api('Login expired'))
    expect(t.stopped()).toEqual({ kind: 'failed', text: 'Login expired' })
    expect(t.stopped()).toBeNull()
  })

  it('makes nothing of an error it got past, or of one it tries again', () => {
    const t = new Turns()
    expect(run(t, user, api('The response stopped arriving'), says('Here it is.'), end())).toEqual([{ kind: 'answer', text: 'Here it is.' }])
    run(t, user, api('API error 529: retrying (attempt 1/10) in 1 s'))
    expect(t.stopped()).toBeNull()
  })
})
