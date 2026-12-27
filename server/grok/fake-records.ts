import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { encode } from './protobuf.ts'

type Blob = { bytes: Buffer; hash: Buffer }
const blobOf = (what: Buffer | object): Blob => {
  const bytes = Buffer.isBuffer(what) ? what : Buffer.from(JSON.stringify(what))
  return { bytes, hash: createHash('sha256').update(bytes).digest() }
}

let last = 0
/** Microseconds, each one later than the one before. */
const now = () => (last = Math.max(last + 1, Date.now() * 1000))

export type FakeStep = { kind: 'text'; text: string } | { kind: 'thinking'; text: string } | { kind: 'call'; id: string; name: string; args: Record<string, unknown>; result: string; failed?: boolean }

export interface FakeTurn {
  id: string
  request: string
  text: string
  own: boolean
  tasks: { call: string; description: string }[]
  images: number
  at: number
  steps: (FakeStep & { at: number; end: number })[]
  over: { at: number; cancelled: boolean } | null
}

/** One conversation, as Grok writes it down. */
export class FakeConversation {
  readonly id: string
  readonly cwd: string
  title: string
  used = 0
  model = 'grok-5'
  effort = 'high'
  turns: FakeTurn[] = []
  /** what it called, and what isn't over */
  open: { id: string; name: string; args: Record<string, unknown> }[] = []
  private messages: object[] = [{ role: 'system', content: 'You are Grok.' }, { role: 'user', content: 'The folder is empty.' }]
  private readonly dir: string
  private readonly made: number
  private readonly db: DatabaseSync

  constructor(home: string, cwd: string, title = '', id = randomUUID() as string, made = Date.now()) {
    this.id = id
    this.cwd = cwd
    this.title = title
    this.made = made
    this.dir = path.join(home, 'agent-host', 'sessions', id)
    mkdirSync(this.dir, { recursive: true })
    this.db = new DatabaseSync(path.join(this.dir, 'session.sqlite'))
    this.db.exec('create table if not exists ItemTable (key text unique on conflict replace, value blob); create table if not exists cursorDiskKV (key text unique on conflict replace, value blob)')
    this.save()
  }

  begin(turn: Partial<FakeTurn> & { text: string }): FakeTurn {
    const t: FakeTurn = { id: randomUUID(), request: randomUUID(), own: false, tasks: [], images: 0, at: now(), steps: [], over: null, ...turn }
    this.turns.push(t)
    this.messages.push({ role: 'user', content: [{ type: 'text', text: t.text }] })
    if (!this.title && !t.own) this.title = t.text.split('\n')[0].slice(0, 60)
    this.save()
    return t
  }

  calls(call: { id: string; name: string; args: Record<string, unknown> }): void {
    this.open.push(call)
    this.save()
  }

  step(s: FakeStep): void {
    const at = now()
    this.turns.at(-1)!.steps.push({ ...s, at, end: now() } as FakeTurn['steps'][number])
    if (s.kind === 'call') {
      const { id: toolCallId, name: toolName, args, result, failed = false } = s
      this.open = this.open.filter((c) => c.id !== toolCallId)
      this.messages.push(
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName, args }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId, toolName, result }], ...(failed ? { providerOptions: { cursor: { highLevelToolCallResult: { isError: true } } } } : {}) },
      )
    }
    this.save()
  }

  end(cancelled = false): void {
    const t = this.turns.at(-1)
    if (!t || t.over) return
    this.open = []
    t.over = { at: Math.round(now() / 1000), cancelled }
    this.save()
  }

  summarized(): void {
    this.messages = [...this.messages.slice(0, 2), { role: 'user', content: `[Previous conversation summary]: ${randomUUID()}` }]
    this.save()
  }

  /** Somebody took the last message back. */
  back(): void {
    this.turns.pop()
    this.save()
  }

  save(at = Date.now()): void {
    // the folder is gone when a test is over
    if (!existsSync(this.dir)) return
    const blobs: Blob[] = []
    const put = (what: Buffer | object) => {
      const b = blobOf(what)
      blobs.push(b)
      return b.hash
    }
    const step = (s: FakeTurn['steps'][number]) => {
      const [ms, end] = [Math.round(s.at / 1000), Math.round(s.end / 1000)]
      if (s.kind === 'text') return put(encode([[1, [[1, s.text], [2, ms], [3, end], [1000, s.at], [1001, s.end]]]]))
      if (s.kind === 'thinking') return put(encode([[3, [[1, s.text], [2, 1], [3, ms], [4, end], [1000, s.at], [1001, s.end]]]]))
      return put(encode([[2, [[57, s.id], [59, ms], [60, end], [1005, s.at], [1006, s.end]]]]))
    }
    const user = (t: FakeTurn) =>
      put(encode([
        [1, t.text],
        [2, t.id],
        ...(t.images > 0 ? [[3, Array.from({ length: t.images }, () => [1, [[7, 'image/png']]])] as [number, [number, unknown][]]] : []),
        ...(t.own ? [[5, 1] as [number, number]] : []),
        [25, Math.round(t.at / 1000)],
        ...t.tasks.map((k) => [1002, [[4, k.description], [10, k.call]]] as [number, [number, unknown][]]),
        [1003, t.at],
      ]))
    const turns = this.turns.map((t) => put(encode([[1, [[1, user(t)], ...t.steps.map((s) => [2, step(s)] as [number, Buffer]), [3, t.request], [10, t.id], ...(t.over ? [[17, [[1, t.request], [2, t.over.cancelled ? 4 : 2], [4, t.over.at]]] as [number, unknown]] : [])]]])))
    const latest = this.turns.at(-1)
    const root = put(encode([
      ...this.messages.map((m) => [1, put(m)] as [number, Buffer]),
      ...this.open.map((c) => [4, Buffer.from(JSON.stringify({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: c.id, toolName: c.name, args: c.args }] }))] as [number, Buffer]),
      [5, [[1, this.used], [2, 256_000]]],
      ...turns.map((h) => [8, h] as [number, Buffer]),
      ...(latest ? [[52, [[1, latest.request], [2, latest.over ? (latest.over.cancelled ? 4 : 2) : 1], ...(latest.over ? [[4, latest.over.at]] : [])]] as [number, [number, unknown][]]] : []),
    ]))
    const kv = this.db.prepare('insert into cursorDiskKV values (?, ?)')
    const item = this.db.prepare('insert into ItemTable values (?, ?)')
    this.db.exec('begin')
    for (const b of blobs) kv.run(`agentKv:blob:${b.hash.toString('hex')}`, b.bytes)
    item.run('agentHost:sessionManifest', JSON.stringify({ latestRootBlobIdHex: root.toString('hex') }))
    item.run('agentHost:turnModel', JSON.stringify({ modelId: this.model, parameters: [{ id: 'reasoning', value: this.effort }] }))
    this.db.exec('commit')
    // without a message there is nothing in it, which has a hash, too
    const head = this.turns.length > 0 ? root : blobOf(Buffer.alloc(0)).hash
    writeFileSync(path.join(this.dir, 'meta.json'), JSON.stringify({ sessionId: this.id, createdAtMs: this.made, updatedAtMs: at, isArchived: false, workspacePaths: [this.cwd], latestRootBlobIdHex: head.toString('hex'), ...(this.title ? { title: this.title } : {}) }))
  }

  /** As if all of it had happened back then. */
  date(at: number): void {
    const by = at * 1000 - (this.turns.at(-1)?.at ?? now())
    for (const t of this.turns) {
      t.at += by
      for (const s of t.steps) Object.assign(s, { at: s.at + by, end: s.end + by })
      if (t.over) t.over.at += Math.round(by / 1000)
    }
    this.save(at)
    utimesSync(path.join(this.dir, 'session.sqlite'), at / 1000, at / 1000)
  }
}

/** The folder that Grok keeps its conversations in. */
export class FakeRecords {
  readonly home: string
  private readonly all = new Map<string, FakeConversation>()
  /** who has a conversation: nobody else can have it then */
  private readonly holders = new Map<string, object>()

  constructor(home: string) {
    this.home = home
    mkdirSync(path.join(home, 'agent-host', 'sessions'), { recursive: true })
  }

  create(cwd: string, title = '', id?: string, at?: number): FakeConversation {
    const c = new FakeConversation(this.home, cwd, title, id, at)
    this.all.set(c.id, c)
    return c
  }

  of(id: string): FakeConversation | undefined {
    return this.all.get(id)
  }

  /** Whether `who` has it now. */
  hold(id: string, who: object): boolean {
    if ((this.holders.get(id) ?? who) !== who) return false
    this.holders.set(id, who)
    return true
  }

  letGo(who: object): void {
    for (const [id, by] of this.holders) if (by === who) this.holders.delete(id)
  }

  /** What is open in a terminal. */
  opened(id: string, pid: number): void {
    const file = path.join(this.home, 'active_sessions.json')
    const all = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as object[]) : []
    writeFileSync(file, JSON.stringify([...all, { session_id: id, pid, opened_at: new Date().toISOString() }]))
  }
}

const DAY = 24 * 3600_000

/** What somebody did in terminals before: one that ended, with a subagent, and one that is open outside tmux. */
export function writeSome(records: FakeRecords, cwd: string): { open: string } {
  const [ended, helper, open] = ['d3a1f0aa-0001-4000-8000-000000000001', 'd3a1f0aa-0002-4000-8000-000000000002', 'd3a1f0aa-0003-4000-8000-000000000003']
  const at = Date.now() - DAY
  const a = records.create(cwd, 'Read the update notes', ended, at)
  a.begin({ text: 'What does the update change? Let a helper read the notes.' })
  a.step({ kind: 'call', id: 'call_notes', name: 'Task', args: { description: 'Read the notes', prompt: 'Read the update notes and say what changes.', subagent_type: 'explore' }, result: 'This is the output of the subagent:\n\nresponse:\n<response>\nTwo settings have new names.\n</response>\n\nAgent ID: x' })
  a.step({ kind: 'text', text: 'Little: **two settings** have new names.' })
  a.end()
  a.date(at)
  const h = records.create(cwd, 'Read the notes', helper, at)
  h.begin({ id: 'subagent-task-call_notes', text: 'Read the update notes and say what changes.' })
  h.step({ kind: 'text', text: 'Two settings have new names.' })
  h.end()
  h.date(at)
  const o = records.create(cwd, 'Tidy the scripts folder', open)
  o.begin({ text: 'Which scripts does nobody use any more?' })
  o.step({ kind: 'text', text: 'Three of 21: they weren’t started this year.' })
  o.end()
  o.date(Date.now() - 600_000)
  return { open }
}
