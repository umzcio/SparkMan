import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import type { EventEnvelope, SessionLine, SubagentInfo } from '../../src/host-sessions/protocol.ts'
import { plain, shorten } from '../notices/text.ts'
import { branchOf, EntryReader, toEvents, writtenIn, type OmpEntry } from './entries.ts'
import { textOf } from './tools.ts'

const NAME = /^[^/]+_([0-9a-f][\w-]{7,79})\.jsonl$/

/** The id of the session in a file, which omp has in its name. */
export const idIn = (file: string | undefined): string | undefined => (file ? NAME.exec(path.basename(file))?.[1] : undefined)

/** Reads what has been added to a session file since the last time, and all of it again when omp wrote it anew. */
export class SessionTail {
  private readonly file: string
  private ino = 0
  private at = 0
  private rest: Buffer = Buffer.alloc(0)

  constructor(file: string) {
    this.file = file
  }

  next(): { anew: boolean; entries: OmpEntry[] } {
    let fd: number
    try {
      fd = openSync(this.file, 'r')
    } catch {
      return { anew: false, entries: [] }
    }
    try {
      const { size, ino } = fstatSync(fd)
      const anew = ino !== this.ino || size < this.at
      if (anew) {
        this.ino = ino
        this.at = 0
        this.rest = Buffer.alloc(0)
      }
      if (size === this.at) return { anew, entries: [] }
      const chunk = Buffer.alloc(size - this.at)
      const n = readSync(fd, chunk, 0, chunk.length, this.at)
      this.at += n
      const all = Buffer.concat([this.rest, chunk.subarray(0, n)])
      const end = all.lastIndexOf(10) + 1
      this.rest = all.subarray(end)
      const entries = all.subarray(0, end).toString('utf8').split('\n').flatMap((l): OmpEntry[] => {
        try {
          const e = l.trim() ? (JSON.parse(l) as unknown) : null
          return typeof e === 'object' && e !== null ? [e as OmpEntry] : []
        } catch {
          return []
        }
      })
      return { anew, entries }
    } finally {
      closeSync(fd)
    }
  }
}

/** What the file of a session says about it. */
export interface OmpRecord {
  id: string
  file: string
  cwd: string
  title: string
  model: string
  /** somebody wrote something in it */
  used: boolean
  state: 'working' | 'waiting' | 'idle'
  startedAt: number
  at: number
  line?: SessionLine
  /** what a subagent was started with */
  init?: OmpEntry
}

/** Keeps up with one file. */
class Record {
  private readonly tail: SessionTail
  private stamp = ''
  private readonly asks = new Set<string>()
  now: OmpRecord

  constructor(file: string) {
    this.tail = new SessionTail(file)
    this.now = this.blank(file)
  }

  private blank(file: string): OmpRecord {
    this.asks.clear()
    return { id: idIn(file) ?? '', file, cwd: '', title: '', model: '', used: false, state: 'idle', startedAt: 0, at: 0 }
  }

  look(): OmpRecord | null {
    let stamp: string
    try {
      const { mtimeMs, size, ino } = statSync(this.now.file)
      stamp = `${ino}:${mtimeMs}:${size}`
    } catch {
      return null
    }
    if (stamp === this.stamp) return this.now
    this.stamp = stamp
    const { anew, entries } = this.tail.next()
    if (anew) this.now = this.blank(this.now.file)
    for (const e of entries) this.read(e)
    return this.now
  }

  private read(e: OmpEntry): void {
    const { now } = this
    const at = Date.parse(e.timestamp ?? '') || now.at
    const m = e.message
    if (e.type === 'session') Object.assign(now, { id: e.id ?? now.id, cwd: e.cwd ?? '', startedAt: at, at })
    else if ((e.type === 'title' || e.type === 'title_change') && e.title) now.title = e.title
    // it begins at once
    else if (e.type === 'session_init') Object.assign(now, { init: e, state: 'working' })
    else if (e.type === 'model_change' && e.model) now.model = e.model
    else if (e.customType === 'tool_approval_requested') this.asks.add(String(e.data?.toolCallId))
    else if (e.customType === 'tool_approval_resolved') this.asks.delete(String(e.data?.toolCallId))
    const said = writtenIn(e)
    if (said !== null) {
      if (!now.used && !now.title) now.title = said.split('\n')[0].trim()
      now.used = true
    }
    if (said !== null || e.type === 'message') {
      now.at = at
      const calls = m?.role === 'assistant' && Array.isArray(m.content) ? m.content.filter((b) => b.type === 'toolCall') : []
      const over = m?.role === 'assistant' && (calls.length === 0 || m.stopReason === 'aborted' || m.stopReason === 'error')
      if (over) this.asks.clear()
      // its own way to ask has no other mark
      now.state = over ? 'idle' : calls.some((c) => c.name === 'ask' || c.name === 'ask_user') ? 'waiting' : 'working'
      const text = m?.role === 'assistant' ? plain(textOf(m.content)) : ''
      if (text) now.line = { kind: 'said', text: shorten(text, 160), at }
    }
    if (e.customType === 'session_exit') now.state = 'idle'
    else if (now.state !== 'idle' && e.customType?.startsWith('tool_approval_')) now.state = this.asks.size > 0 ? 'waiting' : 'working'
  }
}

/** What omp keeps about the sessions on this host, whoever had them. It is only read. */
export class OmpRecords {
  /** omp's own folders: that of the sessions here, and that of whoever runs it in a terminal */
  readonly homes: string[]
  private readonly pollMs?: number
  private readonly records = new Map<string, Record>()
  private readonly feeds = new Map<string, OmpFeed>()

  constructor(homes: string[], pollMs?: number) {
    this.homes = homes
    this.pollMs = pollMs
  }

  /** Whether a file is that of a session, not of a subagent. */
  has(file: string): boolean {
    return idIn(file) !== undefined && this.homes.some((h) => path.dirname(path.dirname(file)) === path.join(h, 'sessions'))
  }

  of(file: string | undefined): OmpRecord | null {
    if (!file) return null
    let r = this.records.get(file)
    if (!r) this.records.set(file, (r = new Record(file)))
    const now = r.look()
    if (!now) this.records.delete(file)
    return now
  }

  all(): OmpRecord[] {
    return this.homes.flatMap((h) => {
      const dir = path.join(h, 'sessions')
      return listIn(dir).flatMap((bucket) => listIn(path.join(dir, bucket)).flatMap((name) => (NAME.test(name) ? (this.of(path.join(dir, bucket, name)) ?? []) : [])))
    })
  }

  read(file: string, over: boolean): EventEnvelope[] {
    return toEvents(new SessionTail(file).next().entries, this.of(file)?.cwd || '/', over)
  }

  feed(file: string, agent = false): OmpFeed {
    let feed = this.feeds.get(file)
    if (!feed) {
      feed = new OmpFeed(file, this.of(file)?.cwd || '/', { agent, ...(this.pollMs ? { pollMs: this.pollMs } : {}) })
      this.feeds.set(file, feed)
      // the ones that were read first go first
      if (this.feeds.size > 50) this.feeds.delete(this.feeds.keys().next().value!)
    }
    return feed
  }

  /** The subagents of a session, and theirs: each has a file in the folder that belongs to the one of its session. */
  subagents(file: string, running: boolean): (SubagentInfo & { file: string })[] {
    const out: (SubagentInfo & { file: string })[] = []
    const add = (dir: string, deep: number) => {
      for (const name of listIn(dir)) {
        if (!name.endsWith('.jsonl')) continue
        const at = path.join(dir, name)
        const r = this.of(at)
        // other lists of omp's are kept there as well
        if (!r?.init || !r.id) continue
        const { agent, parentToolCallId, resolvedModel } = r.init
        const model = (r.model || resolvedModel || '').replace(/^\w+\//, '').replace(/:(?:low|medium|high)$/, '')
        out.push({ id: r.id, file: at, name: name.slice(0, -6), type: agent === 'task' || !agent ? 'general' : agent, state: r.state === 'idle' ? 'done' : running ? 'running' : 'stopped', startedAt: r.startedAt, lastAt: r.at, ...(model ? { model } : {}), ...(parentToolCallId ? { toolUseId: parentToolCallId } : {}) })
        if (deep < 5) add(at.slice(0, -6), deep + 1)
      }
    }
    add(file.replace(/\.jsonl$/, ''), 0)
    return out.sort((a, b) => b.startedAt - a.startedAt)
  }
}

const listIn = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** A conversation as its file has it, for as long as somebody reads along. */
export class OmpFeed {
  private readonly tail: SessionTail
  private readonly reader: EntryReader
  private readonly agent: boolean
  private readonly pollMs: number
  /** the lines that were read: omp can write the whole file anew */
  private readonly seen = new Set<string>()
  private readonly events: EventEnvelope[] = []
  private readonly listeners = new Set<(env: EventEnvelope) => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  /** which model answers, as omp calls it */
  model: string | null = null

  constructor(file: string, cwd: string, opts: { agent?: boolean; pollMs?: number } = {}) {
    this.tail = new SessionTail(file)
    this.agent = opts.agent === true
    this.reader = new EntryReader(cwd, this.agent)
    this.pollMs = opts.pollMs ?? 400
  }

  private look(): void {
    const { entries } = this.tail.next()
    for (const e of this.seen.size > 0 ? entries : branchOf(entries)) {
      if (!e.id || this.seen.has(e.id)) continue
      this.seen.add(e.id)
      if (e.type === 'model_change' && e.model) this.model = e.model
      for (const env of this.reader.read(e)) {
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

/** An omp somebody started in a terminal, with the file of the conversation on its screen. */
export interface OmpProcess {
  pid: number
  file: string
}

/** omp keeps the file of the conversation on its screen open, from its first answer on, and changes to another one with /new and /resume. */
function fileOn(pid: number, homes: string[]): string | null {
  const files = listIn(`/proc/${pid}/fd`).flatMap((fd) => {
    try {
      const to = readlinkSync(`/proc/${pid}/fd/${fd}`)
      return idIn(to) && homes.some((h) => path.dirname(path.dirname(to)) === path.join(h, 'sessions')) ? [to] : []
    } catch {
      return []
    }
  })
  // two for a moment, while it changes
  return files.sort().at(-1) ?? null
}

/** Those that run with a terminal and have a conversation. In its other modes omp works for a program, such as this one. */
export function ompProcesses(homes: string[]): OmpProcess[] {
  const mine = process.getuid?.()
  return listIn('/proc').flatMap((name): OmpProcess[] => {
    const pid = Number(name)
    if (!Number.isInteger(pid)) return []
    try {
      if (readFileSync(`/proc/${pid}/comm`, 'utf8').trim() !== 'omp' || statSync(`/proc/${pid}`).uid !== mine) return []
      if (!/^\/dev\/(pts\/|tty)/.test(readlinkSync(`/proc/${pid}/fd/0`))) return []
      const file = fileOn(pid, homes)
      return file ? [{ pid, file }] : []
    } catch {
      return []
    }
  })
}
