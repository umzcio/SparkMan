// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import type { AgentEvent } from '../../src/host-sessions/protocol.ts'
import { lastEvents, Line } from './lines.ts'

const follow = (...events: AgentEvent[]) => {
  const line = new Line()
  events.forEach((event, i) => line.next({ event, ts: i + 1 }))
  return line
}
const user = { kind: 'user', text: 'Go' } as const
const says = (text: string): AgentEvent => ({ kind: 'assistant_text', messageId: 'm', text })
const calls = (input: Record<string, unknown>): AgentEvent => ({ kind: 'tool_use', toolUseId: 't', name: 'Bash', input })
const ended: AgentEvent = { kind: 'turn_end', costUsd: 0, durationMs: 1, isError: false, numTurns: 1 }

it('says what is done or was said last while it works', () => {
  expect(follow(says('Hello.'), ended, user).now('working')).toEqual({ kind: 'doing', text: 'Thinking…', at: 3 })
  expect(follow(user, says('**First** the logs.')).now('working')).toEqual({ kind: 'doing', text: 'First the logs.', at: 2 })
  expect(follow(user, says('First the logs.'), calls({ command: 'tail x.log', description: 'Read the log' })).now('working')).toEqual({ kind: 'doing', text: 'Read the log', at: 3 })
  expect(follow(user, calls({ command: 'pnpm build' })).now('working')?.text).toBe('pnpm build')
})

it('says how its last answer begins when it is done, whatever came after that', () => {
  const line = follow(user, says('I’ll look.'), calls({ command: 'ls' }), says('All fine.'), ended)
  expect(line.now('idle')).toEqual({ kind: 'said', text: 'All fine.', at: 4 })
  expect([line.saidAt, line.wroteAt]).toEqual([4, 1])
  expect(follow(user).now('idle')).toBeUndefined()
  expect(follow(user, says('```\nonly code\n```')).now('idle')).toBeUndefined()
  expect(follow(user, { kind: 'error', message: 'No connection' }).now('idle')?.text).toBe('No connection')
})

it('says what it waits for', () => {
  const request: AgentEvent = { kind: 'permission_request', requestId: 'r', toolUseId: 't', toolName: 'Bash', input: { command: 'make docs' } }
  expect(follow(user, request).now('asks')).toEqual({ kind: 'asks', text: 'Wants your OK: make docs', at: 2 })
  // a terminal has no such event
  expect(follow(user, calls({ command: 'make docs' })).now('asks')?.text).toBe('Wants your OK: make docs')
  expect(follow(user, request, { kind: 'permission_resolved', requestId: 'r', behavior: 'allow' }).now('asks')?.text).toBe('It waits for you.')
})

it('reads the end of a log, also when that begins in the middle of a line', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lines-'))
  try {
    const file = path.join(dir, 'a.jsonl')
    writeFileSync(file, `${JSON.stringify({ seq: 1, ts: 1, event: says('x'.repeat(1_100_000)) })}\n${JSON.stringify({ seq: 2, ts: 2, event: says('The end.') })}\n{"seq":3,"ts`)
    expect(lastEvents(file).map((e) => e.seq)).toEqual([2])
    expect(lastEvents(path.join(dir, 'none.jsonl'))).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
