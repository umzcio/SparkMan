import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import path from 'node:path'
import type { EventEnvelope, SubagentInfo } from '../../src/host-sessions/protocol.ts'
import { familyOf } from '../host-sessions/processes.ts'
import { RecordReader } from './reader.ts'
import { Follower, GrokRecord, type Snapshot } from './record.ts'
import { HELPERS, toCard } from './tools.ts'

const ID = /^[\w-]{1,120}$/
/** the hash of nothing: no message was sent yet */
const NOTHING = 'e3b0c44298fc1c14'
const LOOK_MS = 1000
/** a model can think that long without a word; a turn that broke off says nothing more, ever */
const QUIET_MS = 5 * 60_000
/** records that stay open in memory, with all that is in them */
const MOST_OPEN = 30
const CHILD = 'subagent-task-'

/** What Grok says about one of its conversations. */
export interface Conversation {
  id: string
  title: string
  cwd: string
  archived: boolean
  /** somebody wrote something in it */
  begun: boolean
  createdAt: number
  at: number
}

/** A Grok that has a conversation open in a terminal. */
export interface GrokProcess {
  pid: number
  conversation: string
  /** the last one it opened is on its screen */
  at: number
}

interface Meta {
  title?: string
  createdAtMs?: number
  updatedAtMs?: number
  isArchived?: boolean
  workspacePaths?: string[]
  latestRootBlobIdHex?: string
}

const names = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
const mtime = (file: string): number => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0

/** Whether a process is a Grok that somebody started in a terminal. */
function inTerminal(pid: number): boolean {
  try {
    return readFileSync(`/proc/${pid}/comm`, 'utf8').startsWith('grok') && statSync(`/proc/${pid}`).uid === process.getuid?.() && /^\/dev\/(pts\/|tty)/.test(readlinkSync(`/proc/${pid}/fd/0`))
  } catch {
    return false
  }
}

/** A conversation as its record has it, for as long as somebody reads along. */
export class GrokFeed {
  private readonly follower: Follower
  private readonly reader: RecordReader
  private readonly pollMs: number
  private readonly events: EventEnvelope[] = []
  private readonly listeners = new Set<(env: EventEnvelope) => void>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(record: GrokRecord, session: string, cwd: string, pollMs = 400) {
    this.follower = new Follower(record)
    this.reader = new RecordReader(session, cwd)
    this.pollMs = pollMs
  }

  /** which model answers */
  get model(): string | null {
    return this.follower.snapshot?.model ?? null
  }

  private look(): void {
    const items = this.follower.next()
    for (const { ts, event } of this.reader.read(items, this.follower.snapshot)) {
      const last = this.events.at(-1)
      const env = { seq: (last?.seq ?? 0) + 1, ts: Math.max(ts, last?.ts ?? 0), event }
      this.events.push(env)
      for (const fn of this.listeners) fn(env)
    }
  }

  async all(): Promise<EventEnvelope[]> {
    this.look()
    return [...this.events]
  }

  eventsAfter(after: number): EventEnvelope[] {
    return this.events.filter((e) => e.seq > after)
  }

  subscribe(fn: (env: EventEnvelope) => void): () => void {
    this.listeners.add(fn)
    this.timer ??= setInterval(() => this.look(), this.pollMs)
    this.timer.unref()
    return () => {
      this.listeners.delete(fn)
      if (this.listeners.size > 0 || !this.timer) return
      clearInterval(this.timer)
      this.timer = null
    }
  }
}

/** How things are in a conversation, in a few words. */
interface Summary {
  working: boolean
  asks: boolean
  /** the first thing somebody wrote, and the last thing it said */
  first: string
  said: { text: string; at: number } | null
  /** the call of another conversation that began this one: it is a subagent's */
  by: string | null
  model: string | null
  helpers: { call: string; name: string; type: string; at: number }[]
}

function summaryOf(s: Snapshot, record: GrokRecord, cwd: string): Summary {
  const texts = s.turns.flatMap((t) => t.steps).filter((x) => x.kind === 'text')
  const last = texts.at(-1)
  const calls = [...s.turns.flatMap((t) => t.steps).flatMap((x) => (x.kind === 'call' ? [{ call: record.call(x.id), at: x.at }] : [])), ...s.open.map((call) => ({ call, at: 0 }))]
  return {
    working: s.working,
    asks: s.open.some((c) => c.name === 'AskQuestion' || c.name === 'CreatePlan'),
    first: s.turns.find((t) => !t.own)?.text.trim() ?? '',
    said: last?.kind === 'text' ? { text: last.text, at: Math.round(last.at / 1000) } : null,
    by: s.turns[0]?.id.startsWith(CHILD) ? s.turns[0].id.slice(CHILD.length) : null,
    model: s.model,
    helpers: calls.flatMap(({ call, at }) => {
      if (!call || !HELPERS.has(call.name)) return []
      const { input } = toCard(call.name, call.args, cwd)
      return [{ call: call.id, name: String(input.description), type: String(input.subagent_type ?? 'agent'), at: Math.round(at / 1000) }]
    }),
  }
}

/** What Grok keeps about the conversations on this host, whoever had them. It is only read. */
export class GrokRecords {
  readonly home: string
  private readonly pollMs?: number
  private looked = { at: 0, ids: [] as string[] }
  private readonly metas = new Map<string, { stamp: number; its: Conversation }>()
  private readonly open = new Map<string, GrokRecord>()
  private readonly sums = new Map<string, { stamp: number; its: Summary | null }>()
  private readonly feeds = new Map<string, GrokFeed>()

  constructor(home: string, pollMs?: number) {
    this.home = home
    this.pollMs = pollMs
  }

  private dir(id: string): string {
    if (!ID.test(id)) throw new Error('Unknown conversation')
    return path.join(this.home, 'agent-host', 'sessions', id)
  }

  private ids(): string[] {
    if (Date.now() - this.looked.at > LOOK_MS) this.looked = { at: Date.now(), ids: names(path.join(this.home, 'agent-host', 'sessions')).filter((id) => ID.test(id)) }
    return this.looked.ids
  }

  record(id: string): GrokRecord {
    const known = this.open.get(id)
    const record = known ?? new GrokRecord(this.dir(id))
    // those that were asked for last stay
    this.open.delete(id)
    this.open.set(id, record)
    if (this.open.size > MOST_OPEN) this.open.delete(this.open.keys().next().value!)
    return record
  }

  /** When something was last written down; 0 for one without a record. */
  writtenAt(id: string): number {
    const file = path.join(this.dir(id), 'session.sqlite')
    return Math.max(mtime(file), mtime(`${file}-wal`))
  }

  of(id: string): Conversation | undefined {
    const file = path.join(this.dir(id), 'meta.json')
    const stamp = mtime(file)
    const known = this.metas.get(id)
    if (stamp === 0) return undefined
    if (known?.stamp === stamp) return known.its
    try {
      const m = JSON.parse(readFileSync(file, 'utf8')) as Meta
      const begun = m.latestRootBlobIdHex !== undefined && !m.latestRootBlobIdHex.startsWith(NOTHING)
      const its: Conversation = { id, title: (m.title ?? '').split('\n')[0].trim(), cwd: m.workspacePaths?.[0] ?? '', archived: m.isArchived === true, begun, createdAt: m.createdAtMs ?? 0, at: m.updatedAtMs ?? m.createdAtMs ?? stamp }
      if (begun && !its.title) its.title = this.summary(id, its.cwd)?.first.split('\n')[0] ?? ''
      this.metas.set(id, { stamp, its })
      return its
    } catch {
      // it is being written
      return known?.its
    }
  }

  /** Those somebody began, and no subagent's. */
  all(): Conversation[] {
    return this.ids().flatMap((id) => {
      const c = this.of(id)
      return c?.begun && !this.summary(id)?.by ? [c] : []
    })
  }

  private summary(id: string, cwd = this.metas.get(id)?.its.cwd ?? '/'): Summary | null {
    const stamp = this.writtenAt(id)
    const known = this.sums.get(id)
    if (known?.stamp === stamp) return known.its
    const record = this.record(id)
    const now = record.snapshot()
    const its = now && summaryOf(now, record, cwd || '/')
    this.sums.set(id, { stamp, its })
    return its
  }

  state(id: string): 'working' | 'waiting' | 'idle' {
    const s = this.summary(id)
    if (!s?.working || Date.now() - this.writtenAt(id) > QUIET_MS) return s?.asks && s.working ? 'waiting' : 'idle'
    return s.asks ? 'waiting' : 'working'
  }

  said(id: string): Summary['said'] {
    return this.summary(id)?.said ?? null
  }

  /** The conversations that are open in a terminal. */
  processes(alive: (pid: number) => boolean = inTerminal): GrokProcess[] {
    try {
      const all = JSON.parse(readFileSync(path.join(this.home, 'active_sessions.json'), 'utf8')) as { session_id: string; pid: number; opened_at?: string }[]
      const last = new Map<number, GrokProcess>()
      for (const s of all) {
        const at = Date.parse(s.opened_at ?? '') || 0
        if (ID.test(s.session_id) && (last.get(s.pid)?.at ?? -1) <= at) last.set(s.pid, { pid: s.pid, conversation: s.session_id, at })
      }
      return [...last.values()].filter((p) => alive(p.pid))
    } catch {
      return []
    }
  }

  /** The conversation on the screen of a process, or of one it started. */
  on(pid: number): string | null {
    const family = familyOf(pid)
    return this.processes((p) => family.has(p))[0]?.conversation ?? null
  }

  /** All that was said in one so far, and how far that goes. `over`: nothing works on it any more. */
  read(id: string, over: boolean): { events: EventEnvelope[]; lines: number } {
    const follower = new Follower(this.record(id))
    const reader = new RecordReader(id, this.of(id)?.cwd || '/')
    const events: EventEnvelope[] = []
    const add = (ts: number, event: EventEnvelope['event']) => events.push({ seq: events.length + 1, ts: Math.max(ts, events.at(-1)?.ts ?? 0), event })
    for (const { ts, event } of reader.read(follower.next(), follower.snapshot)) add(ts, event)
    if (over) for (const event of [...reader.close(), ...reader.lost()]) add(0, event)
    return { events, lines: follower.place }
  }

  /** The conversation that a call of a subagent began. */
  private child(call: string): string | undefined {
    return this.ids().find((id) => this.of(id)?.begun && this.summary(id)?.by === call)
  }

  /** The subagents of a conversation, and theirs. `up`: its program is still there. */
  subagents(id: string, up: boolean): SubagentInfo[] {
    const out: SubagentInfo[] = []
    const add = (from: string, deep: number) => {
      for (const h of this.summary(from)?.helpers ?? []) {
        const child = this.child(h.call)
        if (!child) continue
        const { model = null, working = false } = this.summary(child) ?? {}
        const startedAt = this.of(child)?.createdAt || h.at
        out.push({ id: child, name: h.name, type: h.type, ...(model ? { model } : {}), state: working ? (up ? 'running' : 'stopped') : 'done', startedAt, lastAt: Math.max(startedAt, this.writtenAt(child)), toolUseId: h.call })
        if (deep < 5) add(child, deep + 1)
      }
    }
    if (this.of(id)) add(id, 0)
    return out.sort((a, b) => b.startedAt - a.startedAt)
  }

  feed(id: string): GrokFeed | null {
    if (!ID.test(id)) return null
    const c = this.of(id)
    if (!c) return null
    let feed = this.feeds.get(id)
    if (!feed) {
      feed = new GrokFeed(this.record(id), id, c.cwd, this.pollMs)
      this.feeds.set(id, feed)
      // the ones that were read first go first
      if (this.feeds.size > 50) this.feeds.delete(this.feeds.keys().next().value!)
    }
    return feed
  }
}
