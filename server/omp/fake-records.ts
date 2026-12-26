import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { branchOf, type OmpEntry } from './entries.ts'
import { idIn } from './records.ts'

let made = 0
const newId = () => `b2c8${(++made).toString(16).padStart(4, '0')}-0000-7000-8000-000000000000`

/** A session file as omp writes it. */
export class FakeOmpFile {
  readonly file: string
  private n = 0
  private last: string | null = null

  private constructor(file: string, lines: OmpEntry[]) {
    this.file = file
    this.last = lines.findLast((l) => l.parentId !== undefined)?.id ?? null
    this.n = lines.length
  }

  static begin(home: string, cwd: string, opts: { id?: string; at?: number; title?: string } = {}): FakeOmpFile {
    const { id = newId(), at = Date.now(), title } = opts
    return FakeOmpFile.write(path.join(home, 'sessions', cwd.replaceAll('/', '-') || '-', `${new Date(at).toISOString().replace(/[:.]/g, '-')}_${id}.jsonl`), [...(title ? [{ type: 'title', title }] : []), { type: 'session', id, cwd, timestamp: new Date(at).toISOString() }])
  }

  static write(file: string, lines: OmpEntry[]): FakeOmpFile {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
    return new FakeOmpFile(file, lines)
  }

  static open(file: string): FakeOmpFile {
    return new FakeOmpFile(file, FakeOmpFile.lines(file))
  }

  static lines(file: string): OmpEntry[] {
    return readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as OmpEntry)
  }

  get id(): string {
    return idIn(this.file) ?? FakeOmpFile.lines(this.file).find((l) => l.type === 'session')!.id!
  }

  get cwd(): string {
    return FakeOmpFile.lines(this.file).find((l) => l.type === 'session')?.cwd ?? '/'
  }

  branch(): OmpEntry[] {
    return branchOf(FakeOmpFile.lines(this.file))
  }

  /** `until`: the last line the copy has; all without it */
  copy(home: string, until?: string): FakeOmpFile {
    const to = FakeOmpFile.begin(home, this.cwd)
    const all = this.branch()
    const at = until === undefined ? all.length - 1 : all.findIndex((l) => l.id === until)
    if (until !== undefined && at < 0) throw new Error('Invalid entry ID for forking')
    return FakeOmpFile.write(to.file, [...FakeOmpFile.lines(to.file), ...all.slice(0, at + 1)])
  }


  add(line: Omit<OmpEntry, 'id' | 'parentId'>, at = Date.now()): string {
    const id = `${this.id.slice(0, 8)}-${++this.n}`
    appendFileSync(this.file, `${JSON.stringify({ ...line, id, parentId: this.last, timestamp: new Date(at).toISOString() })}\n`)
    this.last = id
    return id
  }

  say(message: NonNullable<OmpEntry['message']>, at?: number): string {
    return this.add({ type: 'message', message }, at)
  }

  /** The file of a subagent of this session. */
  helper(name: string, task: string, call: string, at = Date.now()): FakeOmpFile {
    const h = FakeOmpFile.write(path.join(this.file.slice(0, -6), `${name}.jsonl`), [{ type: 'session', id: newId(), cwd: this.cwd, timestamp: new Date(at).toISOString() }])
    h.add({ type: 'session_init', agent: 'task', parentToolCallId: call, task, resolvedModel: 'sparkman/gpt-oss-120b' }, at)
    h.say(asked(`Complete assignment thoroughly:\n\n${task}`), at)
    return h
  }
}

const usage = { input: 200, output: 40, cacheRead: 1000, cacheWrite: 0, totalTokens: 1240 }
export const asked = (text: string) => ({ role: 'user' as const, attribution: 'user' as const, content: [{ type: 'text' as const, text }] })
export const said = (text: string) => ({ role: 'assistant' as const, content: [{ type: 'text' as const, text }], usage, stopReason: 'stop' })

const DAY = 24 * 3600_000

/** What somebody did in terminals before: one that ended, with a subagent, and one that is open outside tmux. */
export function writeSome(home: string, cwd: string): { ended: string; open: string } {
  const day = Date.now() - DAY
  const ended = FakeOmpFile.begin(home, cwd, { at: day, title: 'Check the nightly backup' })
  ended.say(asked('Did the backup run last night? Let a helper read the log.'), day)
  const args = { context: 'The nightly backup', tasks: [{ name: 'LogReader', task: 'Read the backup log and say how it ended.' }] }
  ended.say({ role: 'assistant', content: [{ type: 'toolCall', id: 'call-1', name: 'task', arguments: args }], usage, stopReason: 'toolUse' }, day + 1000)
  ended.helper('LogReader', args.tasks[0].task, 'call-1', day + 1000).say(said('It ended without errors at 2:14 AM.'), day + 4000)
  ended.say({ role: 'toolResult', toolCallId: 'call-1', toolName: 'task', content: [{ type: 'text', text: 'Spawned agent `LogReader`.' }], isError: false }, day + 1500)
  ended.say(said('It ran: the log says it ended **without errors** at 2:14 AM.'), day + 5000)
  const open = FakeOmpFile.begin(home, cwd, { at: Date.now() - 600_000, title: 'Look through the web logs' })
  open.say(asked('Which page had the most errors today?'), Date.now() - 600_000)
  open.say(said('The search page: 12 of 19 errors.'), Date.now() - 590_000)
  return { ended: ended.file, open: open.file }
}
