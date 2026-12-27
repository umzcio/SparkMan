import os from 'node:os'
import type { EventEnvelope, Listed, PastSession, SessionLine, SubagentInfo, TerminalSession } from '../../src/host-sessions/protocol.ts'
import { plain, shorten } from '../notices/text.ts'
import { BusyError, type HostSession } from './host-session.ts'
import type { SessionStore } from './store.ts'

/** What an agent's own records say about a conversation. */
export interface KeptConversation {
  id: string
  title: string
  cwd: string
  at: number
}

/** An agent that has a conversation open in a terminal. */
export interface AgentProcess {
  pid: number
  conversation: string
}

/** Reads along with a conversation. */
export interface Feed {
  all(): Promise<EventEnvelope[]>
  eventsAfter(after: number): EventEnvelope[]
  subscribe(fn: (env: EventEnvelope) => void): () => void
  model: string | null
}

export interface ConversationRecords {
  of(id: string): KeptConversation | undefined
  writtenAt(id: string): number
  read(id: string, over: boolean): { events: EventEnvelope[]; lines: number }
  subagents(id: string, up: boolean): SubagentInfo[]
}

/** A session here that a terminal can have for a while. */
export interface SharedSession extends HostSession {
  follow(): Promise<void>
  leave(): void
}

export interface AgentElsewhereOptions<R extends ConversationRecords> {
  store: SessionStore
  records: R
  windows: { of(conversation: string): unknown }
  /** those in terminals on this host */
  processes?: () => AgentProcess[]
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

/** The sessions of an agent on this host that nobody started here, by its own records: in tmux, in other terminals, and those that ended. */
export abstract class Elsewhere<R extends ConversationRecords, S extends SharedSession> {
  private readonly opts: AgentElsewhereOptions<R>
  private readonly store: SessionStore
  protected readonly records: R
  private readonly windows: { of(conversation: string): unknown }
  private last: { at: number; all: AgentProcess[] } = { at: 0, all: [] }
  private readonly taking = new Set<string>()
  private readonly lines = new Map<string, { at: number; line?: SessionLine }>()
  /** sessions of ours that a terminal has */
  private away = new Set<string>()

  protected abstract readonly name: string
  /** its sessions here go by the agent's own record as well, and have to know how much of it they have */
  protected readonly keepsPlace: boolean = false
  /** those in terminals right now, with a conversation that has begun */
  protected abstract open(): AgentProcess[]
  protected abstract stateOf(conversation: string): TerminalSession['state']
  /** the last thing it said */
  protected abstract saidIn(conversation: string): { text: string; at: number } | null
  /** those somebody could go on with */
  protected abstract kept(): KeptConversation[]
  protected abstract feedOf(conversation: string, agent?: string): Feed | null

  constructor(opts: AgentElsewhereOptions<R>) {
    this.opts = opts
    this.store = opts.store
    this.records = opts.records
    this.windows = opts.windows
  }

  private ours(conversation: string): S | null {
    const known = this.store.list().find((s) => s.threadId === conversation)
    return known ? (this.store.get(known.id) as unknown as S) : null
  }

  /** The conversation of a session here, or what the list calls by its own name. */
  private conversationOf(id: string): string {
    return this.store.list().find((s) => s.id === id)?.threadId ?? id
  }

  private processes(fresh = false): AgentProcess[] {
    if (fresh || Date.now() - this.last.at > PROCESSES_MS) this.last = { at: Date.now(), all: (this.opts.processes ?? (() => this.open()))() }
    return this.last.all
  }

  /** The terminals that aren't in tmux: nothing can be typed there. */
  private outside(fresh = false): AgentProcess[] {
    return this.processes(fresh).filter((p) => !this.windows.of(p.conversation) && this.records.writtenAt(p.conversation) > 0)
  }

  /** Keeps a conversation here from now on, with all that was said in it. */
  bring(conversation: string, over: boolean): S {
    const known = this.ours(conversation)
    if (known) return known
    const c = this.records.of(conversation)
    const { events, lines } = this.records.read(conversation, over)
    return this.store.bring({ id: conversation, threadId: conversation, title: this.titleOf(c, events), cwd: c?.cwd || os.homedir(), events, ...(over && !this.keepsPlace ? {} : { transcriptSeq: lines }) }) as unknown as S
  }

  /** A window has a conversation on its screen, or had until now. */
  async follow(conversation: string): Promise<void> {
    if (this.windows.of(conversation)) await this.bring(conversation, false).follow()
    else await this.ours(conversation)?.follow()
  }

  /** Looks which sessions of ours went on in a terminal outside tmux, and which came back. */
  look(): void {
    const now = new Set(this.outside().map((p) => p.conversation))
    for (const id of now) if (!this.away.has(id)) this.ours(id)?.leave()
    for (const id of this.away) if (!now.has(id)) void this.ours(id)?.follow()
    this.away = now
  }

  /** Why a session can't be used here right now; null when it can. */
  holds(id: string): string | null {
    const conversation = this.conversationOf(id)
    return this.outside().some((p) => p.conversation === conversation) ? 'This session is open in a terminal on the host. Go on there, or take it over.' : null
  }

  list(): TerminalSession[] {
    return this.outside().map(({ conversation }): TerminalSession => {
      const own = this.ours(conversation)?.summary
      const c = this.records.of(conversation)
      const line = this.lineOf(conversation)
      return {
        id: own?.id ?? conversation,
        title: own?.title ?? this.titleOf(c),
        profile: '',
        cwd: c?.cwd || own?.cwd || os.homedir(),
        state: this.stateOf(conversation),
        since: Math.round(Math.max(c?.at ?? 0, this.records.writtenAt(conversation))),
        subagents: this.running(conversation),
        taking: this.taking.has(conversation),
        ...(line ? { line } : {}),
      }
    })
  }

  /** Those that ended, or that nobody has open. */
  past(): PastSession[] {
    const here = new Set([...this.store.list().flatMap((s) => s.threadId ?? []), ...this.processes().map((p) => p.conversation)])
    return this.kept()
      .filter((c) => c.cwd !== '' && !here.has(c.id) && this.records.writtenAt(c.id) > 0)
      .sort((a, b) => b.at - a.at)
      .map((c): PastSession & Listed => {
        const line = this.lineOf(c.id)
        return { id: c.id, title: this.titleOf(c), cwd: c.cwd, profile: '', updatedAt: c.at, ...(line ? { line } : {}) }
      })
  }

  /** The last thing it said. */
  private lineOf(conversation: string): SessionLine | undefined {
    const at = this.records.writtenAt(conversation)
    const known = this.lines.get(conversation)
    if (known?.at === at) return known.line
    const said = this.saidIn(conversation)
    const line = said ? { kind: 'said' as const, text: shorten(plain(said.text), 160), at: said.at } : undefined
    this.lines.set(conversation, { at, ...(line ? { line } : {}) })
    return line
  }

  feed(id: string, agent?: string): Feed | null {
    const conversation = this.conversationOf(id)
    if (agent !== undefined && !this.subagents(id).some((a) => a.id === agent)) return null
    return this.feedOf(conversation, agent)
  }

  subagents(id: string): SubagentInfo[] {
    const conversation = this.conversationOf(id)
    // without its process nothing of it works any more
    const up = this.windows.of(conversation) !== undefined || this.processes().some((p) => p.conversation === conversation) || this.ours(conversation)?.activity.since != null
    return this.records.subagents(conversation, up)
  }

  running(id: string): number {
    return this.subagents(id).filter((a) => a.state === 'running').length
  }

  /** Goes on here with one that ended. */
  resume(id: string): HostSession {
    if (!this.past().some((s) => s.id === id)) throw new BusyError('This session isn’t among the earlier ones any more.')
    return this.bring(id, true)
  }

  /** Ends one in its terminal and goes on with it here, at once or when it is done. */
  async take(id: string, wait: boolean): Promise<void> {
    const conversation = this.conversationOf(id)
    if (!this.outside(true).some((p) => p.conversation === conversation)) throw new BusyError('This session isn’t in a terminal any more.')
    this.taking.add(conversation)
    if (wait && this.stateOf(conversation) !== 'idle') return void this.whenDone(conversation)
    await this.move(conversation)
  }

  cancel(id: string): void {
    this.taking.delete(this.conversationOf(id))
  }

  private async whenDone(conversation: string): Promise<void> {
    const { tickMs = 500 } = this.opts
    // it is quiet for a moment between two steps, too
    for (let still = 0; still < 3; ) {
      await nap(tickMs)
      if (!this.taking.has(conversation)) return
      if (!this.outside().some((p) => p.conversation === conversation)) return void this.taking.delete(conversation)
      still = this.stateOf(conversation) === 'idle' ? still + 1 : 0
    }
    await this.move(conversation).catch((err: unknown) => console.warn(`[${this.name}] a session couldn’t be moved here: ${err instanceof Error ? err.message : String(err)}`))
  }

  private async move(conversation: string): Promise<void> {
    const { tickMs = 100, endMs = 10_000, end = (pid: number) => void process.kill(pid, 'SIGTERM'), alive = isAlive } = this.opts
    try {
      const there = this.outside(true).filter((p) => p.conversation === conversation)
      for (const p of there) end(p.pid)
      // it lets go of the conversation before it is done with it
      for (const until = Date.now() + endMs; there.some((p) => alive(p.pid)); await nap(tickMs)) if (Date.now() > until) throw new BusyError(`${this.name} didn’t end in its terminal. End it there with /exit.`)
      this.processes(true)
      if (this.ours(conversation)) await this.ours(conversation)!.follow()
      else this.bring(conversation, true)
      this.away.delete(conversation)
    } finally {
      this.taking.delete(conversation)
    }
  }

  private titleOf(c: KeptConversation | undefined, events: EventEnvelope[] = []): string {
    const first = events.find((e) => e.event.kind === 'user')?.event
    const title = c?.title || (first?.kind === 'user' && first.text.split('\n')[0].trim()) || c?.cwd.split('/').at(-1) || this.name
    return title.length > 60 ? `${title.slice(0, 57)}…` : title
  }
}
