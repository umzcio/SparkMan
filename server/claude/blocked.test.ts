// @vitest-environment node
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, BlockedCall } from '../../src/host-sessions/protocol.ts'
import { allowText, BlockedCalls, reasonIn } from './blocked.ts'

let dir: string
let clock = 0
const line = (d: object) => `${JSON.stringify({ timestamp: new Date(1_700_000_000_000 + ++clock * 1000).toISOString(), ...d })}\n`
const use = (id: string, command: string) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'Do it' } }] } })
const back = (id: string, denied: boolean) => line({ type: 'user', ...(denied ? { toolDenialKind: 'automode-blocked' } : {}), message: { content: [{ type: 'tool_result', tool_use_id: id, content: denied ? 'Permission for this action was denied. Reason: [Unauthorized Access]. If you have other tasks' : 'ok' }] } })
const said = (text: string) => line({ type: 'user', message: { content: text } })
const allowed = (...commands: string[]) => line({ type: 'system', subtype: 'permission_retry', commands })

beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'blocked-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function watched(...files: Array<[name: string, text: string, agent?: string]>) {
  for (const [name, text] of files) writeFileSync(path.join(dir, name), text)
  const calls = new BlockedCalls(() => files.map(([name, , agent]) => ({ file: path.join(dir, name), ...(agent ? { agent } : {}) })), 5)
  let last: BlockedCall[] = []
  const off = calls.along('s', { eventsAfter: () => [], subscribe: () => () => undefined }, 0).subscribe(({ event }: { event: AgentEvent }) => event.kind === 'blocked' && (last = event.calls))
  const see = (want: unknown) => vi.waitFor(() => expect(last).toEqual(want))
  return { calls, see, off, add: (name: string, text: string) => appendFileSync(path.join(dir, name), text) }
}
const like = (o: object) => expect.objectContaining(o)

describe('what auto mode refused', () => {
  it('is told with its whole command and the rule, also from a subagent, until it ran after all', async () => {
    const w = watched(['a.jsonl', said('go') + use('1', 'push\n--now') + back('1', true)], ['b.jsonl', use('2', 'rm ä') + back('2', true), 'Publish'])
    await w.see([like({ id: '1', command: 'push\n--now', reason: 'Unauthorized Access', description: 'Do it', state: 'blocked' }), like({ id: '2', command: 'rm ä', agent: 'Publish' })])
    // the session itself ran what its subagent wasn’t allowed to
    w.add('a.jsonl', use('3', 'rm ä') + back('3', false))
    await w.see([like({ id: '1' })])
    w.off()
  })

  it('says that a retry was allowed, and that it was blocked again', async () => {
    const w = watched(['a.jsonl', use('1', 'push') + back('1', true)])
    await w.see([like({ state: 'blocked' })])
    w.add('a.jsonl', allowed('push'))
    await w.see([like({ id: '1', state: 'allowed' })])
    w.add('a.jsonl', use('2', 'push') + back('2', true))
    await w.see([like({ id: '2', state: 'blocked', again: true })])
    expect(await w.calls.find('s', '1')).toBeNull()
    expect(await w.calls.find('s', '2')).toMatchObject({ command: 'push' })
    w.off()
  })

  it('takes an allowing message for that one only', async () => {
    const w = watched(['a.jsonl', said('go') + use('1', 'push') + back('1', true)], ['b.jsonl', use('2', 'rm a\nrm b') + back('2', true), 'Publish'])
    await w.see([like({ id: '1' }), like({ id: '2' })])
    const text = allowText((await w.calls.find('s', '2'))!)
    expect(text).toContain('blocked it in your subagent “Publish”')
    w.add('a.jsonl', said(text))
    await w.see([like({ id: '1', state: 'blocked' }), like({ id: '2', state: 'allowed' })])
    w.add('a.jsonl', use('3', 'rm a\nrm b') + back('3', false))
    await w.see([like({ id: '1' })])
    w.off()
  })

  it('goes away with the next message somebody writes, not with one from anything else', async () => {
    const w = watched(['a.jsonl', said('go') + use('1', 'push') + back('1', true)], ['b.jsonl', use('2', 'rm') + back('2', true), 'Publish'])
    await w.see([like({ id: '1' }), like({ id: '2' })])
    const waited = (origin: string, commandMode = 'prompt') => line({ type: 'attachment', attachment: { type: 'queued_command', commandMode, prompt: 'and this', origin: { kind: origin } } })
    w.add('a.jsonl', line({ type: 'user', message: { content: '<command-name>/permissions</command-name>' } }) + line({ type: 'user', isMeta: true, message: { content: 'a peer' } }) + waited('peer') + waited('task-notification', 'task-notification') + use('3', 'kill') + back('3', true))
    await w.see([like({ id: '1' }), like({ id: '2' }), like({ id: '3' })])
    // written while Claude was at work
    w.add('a.jsonl', waited('human') + use('4', 'dd') + back('4', true))
    await w.see([like({ id: '4' })])
    w.add('a.jsonl', said('never mind'))
    await w.see([])
    w.off()
  })

  it('stays away in a long conversation, whose last message is far back', async () => {
    const old = ['b.jsonl', use('1', 'rm') + back('1', true), 'Publish'] as [string, string, string]
    const many = Array.from({ length: 450 }, (_, i) => use(`m${i}`, `ls ${i}`) + back(`m${i}`, false)).join('')
    const w = watched(['a.jsonl', said('go') + many + use('2', 'push') + back('2', true)], old)
    await w.see([like({ id: '2' })])
    w.off()
    // more than is read of it
    const far = watched(['a.jsonl', said('go') + line({ type: 'progress', filler: 'x'.repeat(2 * 1024 * 1024) }) + use('3', 'push') + back('3', true)], old)
    await far.see([like({ id: '3' })])
    far.off()
  })

  it('names the reason in short', () => {
    expect(reasonIn('Reason: [Destructive or Unwanted Actions] It deletes. If you have other tasks')).toBe('Destructive or Unwanted Actions')
    expect(reasonIn('Reason: [No rule named] No rule or reason came with this block. The user may. If you have other tasks')).toBe('No rule or reason came with this block.')
    expect(reasonIn('denied')).toBe('')
  })
})
