import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { WireLine, WireLoopEvent } from './types.ts'

const parsed = (file: string): Record<string, unknown> => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {})

/** The folder that Kimi keeps its conversations in. */
export class FakeRecords {
  readonly home: string

  constructor(home: string) {
    this.home = home
    mkdirSync(path.join(home, 'sessions'), { recursive: true })
  }

  dir(id: string): string {
    return path.join(this.home, 'sessions', 'wd_fake', id)
  }

  log(id: string, agent = 'main'): string {
    return path.join(this.dir(id), 'agents', agent, 'wire.jsonl')
  }

  has(id: string): boolean {
    return existsSync(this.dir(id))
  }

  state(id: string, more: Record<string, unknown> = {}): Record<string, unknown> {
    const file = path.join(this.dir(id), 'state.json')
    if (Object.keys(more).length === 0) return parsed(file)
    const now = { ...parsed(file), updatedAt: Date.now(), ...more }
    writeFileSync(file, JSON.stringify(now))
    return now
  }

  create(cwd: string, title = '', id = `session_${randomUUID()}`): string {
    mkdirSync(path.dirname(this.log(id)), { recursive: true })
    this.state(id, { id, cwd, title, archived: false, createdAt: Date.now() })
    this.write(id, { type: 'profile.bind', modelAlias: 'kimi-code/k3-swift', thinkingEffort: 'medium' })
    this.write(id, { type: 'permission.set_mode', mode: 'manual' })
    return id
  }

  write(id: string, line: WireLine, agent = 'main'): void {
    mkdirSync(path.dirname(this.log(id, agent)), { recursive: true })
    appendFileSync(this.log(id, agent), `${JSON.stringify({ time: Date.now(), agentId: agent, ...line })}\n`)
  }

  lines(id: string): WireLine[] {
    return readFileSync(this.log(id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as WireLine)
  }

  /** A program has it open, or not any more. */
  open(id: string, pid: number, on: boolean): void {
    const file = path.join(this.dir(id), 'presence', `${pid}-fake.json`)
    mkdirSync(path.dirname(file), { recursive: true })
    if (on) writeFileSync(file, '{}')
    else rmSync(file, { force: true })
  }

  /** One that was finished a while ago. */
  past(id: string, cwd: string, title: string, at: number, lines: WireLine[], agents: Record<string, WireLine[]> = {}): void {
    this.create(cwd, title, id)
    for (const [agent, all] of Object.entries({ main: lines, ...agents })) {
      all.forEach((l, i) => this.write(id, { ...l, time: at - (all.length - i) * 1000 }, agent))
      utimesSync(this.log(id, agent), at / 1000, at / 1000)
    }
    this.state(id, { lastPrompt: title, createdAt: at, updatedAt: at })
  }
}

const step = (event: WireLoopEvent): WireLine => ({ type: 'context.append_loop_event', event })
export const asked = (text: string, turnId: number): WireLine => ({ type: 'turn.prompt', input: [{ type: 'text', text }], origin: { kind: 'user' }, turnId })
export const said = (text: string): WireLine => step({ type: 'content.part', stepUuid: randomUUID(), block: 0, part: { type: 'text', text } })
export const called = (toolCallId: string, name: string, args: Record<string, unknown>): WireLine => step({ type: 'tool.call', toolCallId, name, args })
export const gave = (toolCallId: string, output: string, isError = false): WireLine => step({ type: 'tool.result', toolCallId, result: { output, ...(isError ? { isError } : {}) } })
export const ended = (turnId: number): WireLine => ({ type: 'turn.ended', turnId, reason: 'completed', durationMs: 4000 })

const DAY = 24 * 3600_000

/** What somebody did in terminals before: one that ended, with a subagent, and one that is open outside tmux. */
export function writeSome(records: FakeRecords, cwd: string): { open: string } {
  const [done, open] = ['session_c4a1f0aa-0001-4000-8000-000000000001', 'session_c4a1f0aa-0002-4000-8000-000000000002']
  records.past(done, cwd, 'Check the certificate dates', Date.now() - DAY, [
    asked('When do the certificates run out? Let a helper look.', 0),
    { type: 'subagent.spawned', subagentId: 'agent-0', subagentName: 'explore', parentToolCallId: 'c1', description: 'Read the dates' },
    called('c1', 'Agent', { description: 'Read the dates', prompt: 'Read the dates of the certificates.', subagent_type: 'explore' }),
    { type: 'subagent.completed', subagentId: 'agent-0' },
    gave('c1', '[summary]\nThe next one runs out in 61 days.'),
    said('The next one runs out in **61 days**.'),
    ended(0),
  ], { 'agent-0': [
    { type: 'turn.prompt', input: [{ type: 'text', text: 'Read the dates of the certificates.' }], origin: { kind: 'system_trigger', name: 'subagent' }, turnId: 0 },
    said('The next one runs out in 61 days.'),
    ended(0),
  ] })
  records.past(open, cwd, 'Sort the photo folders', Date.now() - 600_000, [asked('Which folder has the most photos?', 0), said('The one from the summer: 1,204 photos.'), ended(0)])
  return { open }
}
