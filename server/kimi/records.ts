import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import path from 'node:path'
import type { EventEnvelope, SubagentInfo } from '../../src/host-sessions/protocol.ts'
import { LineTail } from '../host-sessions/tail.ts'
import { WireReader } from './reader.ts'
import type { WireLine } from './types.ts'

const ID = /^[\w-]{1,120}$/
const LOOK_MS = 1000

/** What Kimi says about one of its conversations. */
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

/** A Kimi that has a conversation open in a terminal. */
export interface KimiProcess {
  pid: number
  conversation: string
}

interface State {
  title?: string
  cwd?: string
  archived?: boolean
  lastPrompt?: string
  createdAt?: number
  updatedAt?: number
}

const names = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
const mtime = (file: string): number => {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}
const read = (file: string): string => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const childrenOf = (pid: number): number[] => read(`/proc/${pid}/task/${pid}/children`).split(' ').filter(Boolean).map(Number)

/** A process and everything it started. */
export function familyOf(pid: number): Set<number> {
  const all = new Set([pid])
  for (const p of all) if (all.size < 200) for (const c of childrenOf(p)) all.add(c)
  return all
}

/** The Kimis somebody started in a terminal; the server that this program runs has none. */
export function kimiPids(): number[] {
  const mine = process.getuid?.()
  return names('/proc').flatMap((name): number[] => {
    const pid = Number(name)
    if (!Number.isInteger(pid) || !/^kimi/.test(read(`/proc/${pid}/comm`))) return []
    try {
      return statSync(`/proc/${pid}`).uid === mine && /^\/dev\/(pts\/|tty)/.test(readlinkSync(`/proc/${pid}/fd/0`)) ? [pid] : []
    } catch {
      return []
    }
  })
}

/** A conversation as its record has it, for as long as somebody reads along. */
export class KimiFeed {
  private readonly tail: LineTail<WireLine>
  private readonly reader: WireReader
  private readonly file: string
  private readonly pollMs: number
  private readonly events: EventEnvelope[] = []
  private readonly listeners = new Set<(env: EventEnvelope) => void>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(file: string, session: string, cwd: string, pollMs = 400) {
    this.file = file
    this.tail = new LineTail(file, 0)
    this.reader = new WireReader(session, cwd)
    this.pollMs = pollMs
  }

  get there(): boolean {
    return mtime(this.file) > 0
  }

  /** which model answers */
  get model(): string | null {
    return this.reader.model
  }

  private look(): void {
    for (const l of this.tail.next()) {
      for (const event of this.reader.read(l)) {
        const env = { seq: (this.events.at(-1)?.seq ?? 0) + 1, ts: l.time ?? this.events.at(-1)?.ts ?? 0, event }
        this.events.push(env)
        for (const fn of this.listeners) fn(env)
      }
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

/** What a record says about how things are at its end. */
export interface Summary {
  state: 'working' | 'waiting' | 'idle'
  /** the last thing it said */
  said: { text: string; at: number } | null
  subagents: Omit<SubagentInfo, 'lastAt'>[]
}

/** What Kimi keeps about the conversations on this host, whoever had them. It is only read. */
export class KimiRecords {
  readonly home: string
  private readonly pollMs?: number
  private looked = { at: 0, dirs: new Map<string, string>() }
  private readonly states = new Map<string, { stamp: number; state: Conversation }>()
  private readonly sums = new Map<string, { tail: LineTail<WireLine>; reader: WireReader; agents: Map<string, Summary['subagents'][number]>; said: Summary['said'] }>()
  private readonly feeds = new Map<string, KimiFeed>()

  constructor(home: string, pollMs?: number) {
    this.home = home
    this.pollMs = pollMs
  }

  private dirs(fresh = false): Map<string, string> {
    if (!fresh && Date.now() - this.looked.at < LOOK_MS) return this.looked.dirs
    const root = path.join(this.home, 'sessions')
    const dirs = new Map(names(root).flatMap((folder) => names(path.join(root, folder)).filter((id) => ID.test(id)).map((id) => [id, path.join(root, folder, id)] as const)))
    this.looked = { at: Date.now(), dirs }
    return dirs
  }

  private dir(id: string): string | undefined {
    if (!ID.test(id)) throw new Error('Unknown conversation')
    return this.dirs().get(id) ?? this.dirs(true).get(id)
  }

  /** Kimi's record of what an agent of a conversation did and said. */
  log(id: string, agent = 'main'): string {
    if (!ID.test(agent)) throw new Error('Unknown subagent')
    return path.join(this.dir(id) ?? path.join(this.home, 'sessions', 'none', id), 'agents', agent, 'wire.jsonl')
  }

  /** When something was last written down; 0 for one without a record. */
  writtenAt(id: string, agent?: string): number {
    return mtime(this.log(id, agent))
  }

  of(id: string): Conversation | undefined {
    const dir = this.dir(id)
    if (!dir) return undefined
    const file = path.join(dir, 'state.json')
    const stamp = mtime(file)
    const known = this.states.get(id)
    if (known?.stamp === stamp) return known.state
    try {
      const s = JSON.parse(read(file)) as State
      const state: Conversation = { id, title: (s.title ?? '').split('\n')[0].trim(), cwd: s.cwd ?? '', archived: s.archived === true, begun: Boolean(s.lastPrompt), createdAt: s.createdAt ?? 0, at: s.updatedAt ?? stamp }
      this.states.set(id, { stamp, state })
      return state
    } catch {
      // it is being written
      return known?.state
    }
  }

  all(): Conversation[] {
    return [...this.dirs().keys()].flatMap((id) => this.of(id) ?? [])
  }

  /** It is written to right now: nobody else may. */
  locked(id: string): boolean {
    return mtime(path.join(this.home, 'locks', 'sessions', `${id}.lock`)) > 0
  }

  /** Which of these processes have a conversation open. Kimi keeps a file for each that has, for as long as it does. */
  openIn(pids: ReadonlySet<number>): KimiProcess[] {
    if (pids.size === 0) return []
    return [...this.dirs()].flatMap(([conversation, dir]) =>
      names(path.join(dir, 'presence')).flatMap((name) => {
        const pid = Number(name.split('-')[0])
        return pids.has(pid) ? [{ pid, conversation }] : []
      }),
    )
  }

  /** The conversation on the screen of a process, or of one it started. */
  on(pid: number): string | null {
    const family = familyOf(pid)
    return this.openIn(family)[0]?.conversation ?? (this.dirs(true) && this.openIn(family)[0]?.conversation) ?? null
  }

  /** All that was said in one so far. `over`: nothing works on it any more. */
  read(id: string, over: boolean): { events: EventEnvelope[]; lines: number } {
    const reader = new WireReader(id, this.of(id)?.cwd || '/')
    const events: EventEnvelope[] = []
    let ts = 0
    const add = (all: ReturnType<WireReader['read']>) => all.forEach((event) => events.push({ seq: events.length + 1, ts, event }))
    for (const l of new LineTail<WireLine>(this.log(id), 0).next()) {
      ts = l.time ?? ts
      add(reader.read(l))
    }
    if (over) add([...reader.close(), ...reader.lost()])
    return { events, lines: reader.lines }
  }

  /** How things are in one right now; what was read before isn't read again. */
  summary(id: string, agent = 'main'): Summary {
    const key = `${id}/${agent}`
    let its = this.sums.get(key)
    if (!its) {
      its = { tail: new LineTail(this.log(id, agent), 0), reader: new WireReader(id, this.of(id)?.cwd || '/'), agents: new Map(), said: null }
      this.sums.set(key, its)
    }
    const { tail, reader, agents } = its
    for (const l of tail.next()) {
      if (l.type === 'subagent.spawned') agents.set(l.subagentId, { id: l.subagentId, name: l.description || l.subagentName || 'Subagent', type: l.subagentName ?? 'agent', ...(l.model ? { model: l.model } : {}), state: 'running', startedAt: l.time ?? 0, ...(l.parentToolCallId ? { toolUseId: l.parentToolCallId } : {}) })
      for (const e of reader.read(l)) {
        if (e.kind === 'assistant_text') its.said = { text: e.text, at: l.time ?? 0 }
        const a = e.kind === 'task' && e.status !== 'running' ? agents.get(e.taskId) : undefined
        if (a && e.kind === 'task') a.state = e.status === 'completed' ? 'done' : 'stopped'
      }
    }
    return { state: reader.asks.size > 0 ? 'waiting' : reader.turn ? 'working' : 'idle', said: its.said, subagents: [...agents.values()] }
  }

  /** The subagents of a conversation, and theirs. `up`: its program is still there. */
  subagents(id: string, up: boolean): SubagentInfo[] {
    const out: SubagentInfo[] = []
    const add = (agent: string, deep: number) => {
      for (const a of this.summary(id, agent).subagents) {
        out.push({ ...a, state: a.state === 'running' && !up ? 'stopped' : a.state, lastAt: Math.max(a.startedAt, this.writtenAt(id, a.id)) })
        if (deep < 5) add(a.id, deep + 1)
      }
    }
    if (this.of(id)) add('main', 0)
    return out.sort((a, b) => b.startedAt - a.startedAt)
  }

  feed(id: string, agent = 'main'): KimiFeed | null {
    if (!ID.test(id) || !ID.test(agent)) return null
    const c = this.of(id)
    if (!c) return null
    const key = `${id}/${agent}`
    let feed = this.feeds.get(key)
    if (!feed) {
      feed = new KimiFeed(this.log(id, agent), id, c.cwd, this.pollMs)
      if (!feed.there) return null
      this.feeds.set(key, feed)
      // the ones that were read first go first
      if (this.feeds.size > 50) this.feeds.delete(this.feeds.keys().next().value!)
    }
    return feed
  }
}
