// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import { SessionStore } from '../host-sessions/store.ts'
import type { ClaudeSession } from './session.ts'
import type { AgentQuery, QueryFn } from './types.ts'

let dir: string
const stores: SessionStore[] = []
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'waiting-'))
})
afterEach(() => {
  for (const s of stores.splice(0)) s.closeAll()
  rmSync(dir, { recursive: true, force: true })
})

/** A Claude Code that does what the test says, message by message. */
function script() {
  const got: SDKUserMessage[] = []
  const out: unknown[] = []
  let wake = () => {}
  let over = false
  const say = (m: unknown) => {
    out.push(m)
    wake()
  }
  const cancelled = new Set<string>()
  const queryFn: QueryFn = ({ prompt }) => {
    over = false
    void (async () => {
      for await (const m of prompt) got.push(m)
    })()
    const messages = (async function* () {
      while (!over) {
        const m = out.shift()
        if (m) yield m as SDKMessage
        else await new Promise<void>((r) => (wake = r))
      }
    })()
    return Object.assign(messages, {
      close: () => {
        over = true
        wake()
      },
      cancelAsyncMessage: async (uuid: string) => cancelled.has(uuid),
    }) as unknown as AgentQuery
  }
  const uuid = (n: number) => got[n].uuid as string
  return {
    queryFn, got, cancelled, uuid,
    state: (n: number, state: string) => say({ type: 'command_lifecycle', command_uuid: uuid(n), state }),
    result: () => say({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0, duration_ms: 1, num_turns: 1 }),
    die: () => {
      over = true
      wake()
    },
  }
}

const open = (queryFn: QueryFn) => {
  const store = new SessionStore({ dir, queryFn, defaultCwd: '/' })
  stores.push(store)
  return store
}
const said = (s: ClaudeSession) => s.allEvents().map((e) => e.event).filter((e): e is Extract<AgentEvent, { kind: 'user' | 'queued' }> => e.kind === 'user' || e.kind === 'queued').map((e) => (e.kind === 'user' ? e.text : `${e.on ? '+' : '-'}${e.text}`))
const soon = () => new Promise((r) => setTimeout(r, 20))

describe('a message sent while Claude is at work', () => {
  it('waits, and is part of the conversation once Claude reads it, in the same turn', async () => {
    const c = script()
    const s = open(c.queryFn).create() as ClaudeSession
    s.send('one')
    await soon()
    c.state(0, 'started')
    s.send('two')
    await soon()
    expect(said(s)).toEqual(['one', '+two'])
    c.state(1, 'queued')
    c.state(1, 'started')
    await soon()
    expect(said(s)).toEqual(['one', '+two', '-two', 'two'])
    // one result for both: nothing is left to do
    c.result()
    await soon()
    expect(s.summary.state).toBe('idle')
  })

  it('keeps the session at work when it gets a turn of its own', async () => {
    const c = script()
    const s = open(c.queryFn).create() as ClaudeSession
    s.send('one')
    s.send('two')
    await soon()
    c.state(0, 'started')
    c.result()
    await soon()
    expect(s.summary.state).toBe('running')
    c.state(1, 'started')
    c.result()
    await soon()
    expect(s.summary.state).toBe('idle')
    expect(said(s).at(-1)).toBe('two')
  })

  it('can be taken back, with what came with it, until Claude has read it', async () => {
    const c = script()
    const s = open(c.queryFn).create() as ClaudeSession
    s.send('one')
    await soon()
    c.state(0, 'started')
    s.send('two')
    s.send('three', [], { pictures: ['picture-1.png'], files: [{ name: 'notes.txt', size: 5, path: '/x/notes.txt' }] })
    s.send('four')
    await soon()
    c.state(1, 'started')
    c.cancelled.add(c.uuid(2)).add(c.uuid(3))
    await soon()
    const back = s.takeBack()
    c.state(2, 'cancelled')
    expect(await back).toEqual({ text: 'three\n\nfour', files: ['picture-1.png', 'notes.txt'] })
    expect(said(s)).toEqual(['one', '+two', '+three', '+four', '-two', 'two', '-three', '-four'])
    await expect(s.takeBack()).rejects.toThrow('already read')
    c.result()
    await soon()
    expect(s.summary.state).toBe('idle')
  })

  it('leaves nothing to do when it is taken back between two turns', async () => {
    const c = script()
    const s = open(c.queryFn).create() as ClaudeSession
    s.send('one')
    s.send('two')
    await soon()
    c.state(0, 'started')
    c.result()
    await soon()
    expect(s.summary.state).toBe('running')
    c.cancelled.add(c.uuid(1))
    await s.takeBack()
    expect(s.summary.state).toBe('idle')
  })

  it('gets its turn with a Claude Code that doesn’t say what becomes of messages', async () => {
    const c = script()
    const s = open(c.queryFn).create() as ClaudeSession
    s.send('one')
    s.send('two')
    await soon()
    c.result()
    await soon()
    expect(said(s)).toEqual(['one', '+two', '-two', 'two'])
    expect(s.summary.state).toBe('running')
    c.result()
    await soon()
    expect(s.summary.state).toBe('idle')
  })

  it('stays in the conversation when the process ends, or SparkMan does', async () => {
    const c = script()
    const s = open(c.queryFn).create() as ClaudeSession
    s.send('one')
    s.send('two')
    await soon()
    c.die()
    await soon()
    expect(said(s)).toEqual(['one', '+two', '-two', 'two'])
    expect(s.summary.state).toBe('idle')

    const d = script()
    const first = open(d.queryFn)
    const t = first.create() as ClaudeSession
    t.send('one')
    t.send('two', [], { pictures: ['picture-1.png'], files: [] })
    await soon()
    first.closeAll()
    const again = open(d.queryFn).get(t.id) as ClaudeSession
    expect(again.allEvents().at(-1)?.event).toMatchObject({ kind: 'user', text: 'two', pictures: ['picture-1.png'], uuid: d.uuid(1) })
  })
})
