import os from 'node:os'
import type { Listed, PastSession, SubagentInfo, TerminalSession } from '../../src/host-sessions/protocol.ts'
import { BusyError, type HostSession } from '../host-sessions/host-session.ts'
import type { SessionStore } from '../host-sessions/store.ts'
import { idIn, ompProcesses, type OmpFeed, type OmpProcess, type OmpRecord, type OmpRecords } from './records.ts'
import type { OmpSession } from './session.ts'
import type { OmpWindows } from './windows.ts'

export interface OmpElsewhereOptions {
  store: SessionStore
  records: OmpRecords
  windows: OmpWindows
  /** those in terminals on this host */
  processes?: () => OmpProcess[]
  end?: (pid: number) => void
  alive?: (pid: number) => boolean
  tickMs?: number
  /** how long one may take to end */
  endMs?: number
}

const PROCESSES_MS = 1000
const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The omp sessions on this host that nobody started here: in terminals, and those that ended. */
export class OmpElsewhere {
  private readonly opts: OmpElsewhereOptions
  private readonly store: SessionStore
  private readonly records: OmpRecords
  private readonly windows: OmpWindows
  private last: { at: number; all: OmpProcess[] } = { at: 0, all: [] }
  /** by file */
  private readonly taking = new Set<string>()
  /** sessions of ours that a terminal has, by file */
  private away = new Set<string>()

  constructor(opts: OmpElsewhereOptions) {
    this.opts = opts
    this.store = opts.store
    this.records = opts.records
    this.windows = opts.windows
    // a fork that hasn't begun yet has the file of the one it comes from, but not its window
    this.windows.alias = (id) => idIn(this.store.list().find((s) => s.id === id && !s.forkAt)?.threadId)
    this.windows.known = (name) => (this.store.has(name) ? undefined : this.store.list().find((s) => idIn(s.threadId) === name && !s.forkAt)?.id)
  }

  private ours(file: string): OmpSession | null {
    const known = this.store.list().find((s) => s.threadId === file && !s.forkAt) ?? this.store.list().find((s) => s.id === idIn(file))
    return known ? (this.store.get(known.id) as OmpSession) : null
  }

  /** The file of a session here, or of one that the list calls by omp's own name for it. */
  private fileOf(id: string): string | undefined {
    const own = this.store.list().find((s) => s.id === id)
    return own ? own.threadId : this.records.all().find((r) => r.id === id)?.file
  }

  private processes(fresh = false): OmpProcess[] {
    if (fresh || Date.now() - this.last.at > PROCESSES_MS) this.last = { at: Date.now(), all: (this.opts.processes ?? (() => ompProcesses(this.records.homes)))() }
    return this.last.all
  }

  /** Those that SparkMan takes no part in. */
  private outside(fresh = false): OmpProcess[] {
    return this.processes(fresh).filter(({ file, pid }) => {
      const own = this.ours(file)
      // its window was just closed, and it is on its way out
      if (own?.leaving === pid) return false
      return !this.windows.has(own?.id ?? idIn(file)!) && !own?.inWindow && this.records.of(file)?.used === true
    })
  }

  private bring(r: OmpRecord): OmpSession {
    const s = this.store.bring({ id: r.id, threadId: r.file, title: titleOf(r), cwd: r.cwd || os.homedir(), events: this.records.read(r.file, true) }) as OmpSession
    s.prefer(r.model)
    return s
  }

  /** A window that SparkMan takes part in: one it opened, or one somebody started. */
  async follow(id: string): Promise<void> {
    if (!this.store.has(id)) {
      const { cwd } = await this.windows.hello(id)
      if (!this.store.has(id)) this.store.bring({ id, title: 'New session', cwd, events: [] })
    }
    const session = this.store.get(id) as OmpSession
    session.comeBack()
    await session.follow()
  }

  /** Looks which sessions of ours went on in a terminal by themselves, and which came back. */
  look(): void {
    const now = new Set(this.outside().map((p) => p.file))
    for (const file of now) if (!this.away.has(file)) this.ours(file)?.leave()
    for (const s of this.store.list()) if (s.transcriptSeq !== undefined && s.threadId && !now.has(s.threadId)) (this.store.get(s.id) as OmpSession).comeBack()
    this.away = now
  }

  watch(everyMs = 2000): () => void {
    this.look()
    const timer = setInterval(() => this.look(), everyMs)
    timer.unref()
    return () => clearInterval(timer)
  }

  /** Why a session can't be used here right now; null when it can. */
  holds(id: string): string | null {
    const file = this.store.list().find((s) => s.id === id)?.forkAt ? undefined : this.fileOf(id)
    return file && this.outside().some((p) => p.file === file) ? 'This session is open in a terminal on the host. Go on there, or take it over.' : null
  }

  list(): TerminalSession[] {
    return this.outside().flatMap(({ file }): TerminalSession[] => {
      const r = this.records.of(file)
      if (!r) return []
      const own = this.ours(file)?.summary
      return [{ id: own?.id ?? r.id, title: own?.title ?? titleOf(r), profile: '', cwd: r.cwd || os.homedir(), state: r.state, since: r.at, subagents: this.running(r.id), taking: this.taking.has(file), ...(r.line ? { line: r.line } : {}) }]
    })
  }

  /** Those that ended, or that nobody has open. */
  past(): PastSession[] {
    const sessions = this.store.list()
    const here = new Set([...sessions.flatMap((s) => s.threadId ?? []), ...this.processes().map((p) => p.file)])
    const ids = new Set(sessions.map((s) => s.id))
    return this.records
      .all()
      .filter((r) => r.used && r.line !== undefined && !here.has(r.file) && !ids.has(r.id) && !this.windows.has(r.id))
      .sort((a, b) => b.at - a.at)
      .map((r): PastSession & Listed => ({ id: r.id, title: titleOf(r), cwd: r.cwd, profile: '', updatedAt: r.at, ...(r.line ? { line: r.line } : {}) }))
  }

  feed(id: string, agent?: string): OmpFeed | null {
    const file = this.fileOf(id)
    if (!file) return null
    if (agent === undefined) return this.records.of(file) ? this.records.feed(file) : null
    const its = this.records.subagents(file, true).find((a) => a.id === agent)
    return its ? this.records.feed(its.file, true) : null
  }

  subagents(id: string): SubagentInfo[] {
    const file = this.fileOf(id)
    // a fork that hasn't begun yet has the file of the one it comes from
    if (!file || this.store.list().find((s) => s.id === id)?.forkAt) return []
    const own = this.ours(file)
    // without its process nothing of it works any more
    const up = this.processes().some((p) => p.file === file) || own?.activity.since != null || own?.inWindow === true
    return this.records.subagents(file, up).map(({ file: _, ...a }) => a)
  }

  running(id: string): number {
    return this.subagents(id).filter((a) => a.state === 'running').length
  }

  /** Goes on here with one that ended. */
  resume(id: string): HostSession {
    const r = this.records.all().find((x) => x.id === id)
    if (!r || !this.past().some((s) => s.id === id)) throw new BusyError('This session isn’t among the earlier ones any more.')
    return this.bring(r)
  }

  /** Ends one in its terminal and goes on with it here, at once or when it is done. */
  async take(id: string, wait: boolean): Promise<void> {
    const file = this.fileOf(id)
    if (!file || !this.outside(true).some((p) => p.file === file)) throw new BusyError('This session isn’t in a terminal any more.')
    this.taking.add(file)
    if (wait && !this.quiet(file)) return void this.whenDone(file)
    await this.move(file)
  }

  cancel(id: string): void {
    this.taking.delete(this.fileOf(id) ?? '')
  }

  private quiet(file: string): boolean {
    return this.records.of(file)?.state === 'idle' && !this.records.subagents(file, true).some((a) => a.state === 'running')
  }

  private async whenDone(file: string): Promise<void> {
    const { tickMs = 500 } = this.opts
    // a helper that is done makes it go on
    for (let still = 0; still < 3; ) {
      await nap(tickMs)
      if (!this.taking.has(file)) return
      if (!this.outside().some((p) => p.file === file)) return void this.taking.delete(file)
      still = this.quiet(file) ? still + 1 : 0
    }
    await this.move(file).catch((err: unknown) => console.warn(`[omp] a session couldn’t be moved here: ${err instanceof Error ? err.message : String(err)}`))
  }

  private async move(file: string): Promise<void> {
    const { tickMs = 100, endMs = 10_000, end = (pid: number) => void process.kill(pid, 'SIGTERM'), alive = isAlive } = this.opts
    try {
      const there = this.outside(true).filter((p) => p.file === file)
      for (const p of there) end(p.pid)
      for (const until = Date.now() + endMs; there.some((p) => alive(p.pid)); await nap(tickMs)) if (Date.now() > until) throw new BusyError('omp didn’t end in its terminal. End it there with /quit.')
      this.processes(true)
      const own = this.ours(file)
      const r = this.records.of(file)
      if (own) own.comeBack()
      else if (r) this.bring(r)
      this.away.delete(file)
    } finally {
      this.taking.delete(file)
    }
  }
}

const titleOf = (r: OmpRecord): string => {
  const title = r.title || r.cwd.split('/').at(-1) || 'omp'
  return title.length > 60 ? `${title.slice(0, 57)}…` : title
}
