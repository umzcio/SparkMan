import os from 'node:os'
import type { EventEnvelope, Listed, PastSession, SessionLine, SubagentInfo, TerminalSession } from '../../src/host-sessions/protocol.ts'
import { BusyError, type HostSession } from '../host-sessions/host-session.ts'
import type { SessionStore } from '../host-sessions/store.ts'
import { plain, shorten } from '../notices/text.ts'
import type { AgyFeed } from './feed.ts'
import { agyProcesses, type AgyProcess, type AgyRecords, type Conversation } from './records.ts'
import type { AntigravitySession } from './session.ts'
import type { AntigravityWindows } from './windows.ts'

export interface AgyElsewhereOptions {
  store: SessionStore
  records: AgyRecords
  windows: AntigravityWindows
  /** those in terminals on this host */
  processes?: () => AgyProcess[]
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

/** The Antigravity sessions on this host that nobody started here: in tmux, in other terminals, and those that ended. */
export class AgyElsewhere {
  private readonly opts: AgyElsewhereOptions
  private readonly store: SessionStore
  private readonly records: AgyRecords
  private readonly windows: AntigravityWindows
  private last: { at: number; all: AgyProcess[] } = { at: 0, all: [] }
  private readonly taking = new Set<string>()
  private readonly lines = new Map<string, { at: number; line?: SessionLine }>()
  /** sessions of ours that a terminal has */
  private away = new Set<string>()

  constructor(opts: AgyElsewhereOptions) {
    this.opts = opts
    this.store = opts.store
    this.records = opts.records
    this.windows = opts.windows
  }

  private ours(conversation: string): AntigravitySession | null {
    const known = this.store.list().find((s) => s.threadId === conversation)
    return known ? (this.store.get(known.id) as AntigravitySession) : null
  }

  /** The conversation of a session here, or what the list calls by its own name. */
  private conversationOf(id: string): string {
    return this.store.list().find((s) => s.id === id)?.threadId ?? id
  }

  private processes(fresh = false): AgyProcess[] {
    if (fresh || Date.now() - this.last.at > PROCESSES_MS) this.last = { at: Date.now(), all: (this.opts.processes ?? (() => agyProcesses(this.records.home)))() }
    return this.last.all
  }

  /** The terminals that aren't in tmux: nothing can be typed there. */
  private outside(fresh = false): AgyProcess[] {
    return this.processes(fresh).filter((p) => !this.windows.of(p.conversation) && this.records.writtenAt(p.conversation) > 0)
  }

  /** Keeps a conversation here from now on, with all that was said in it. */
  bring(conversation: string, over: boolean): AntigravitySession {
    const known = this.ours(conversation)
    if (known) return known
    const c = this.records.of(conversation)
    const { events, lines } = this.records.read(conversation, over)
    return this.store.bring({ id: conversation, threadId: conversation, title: titleOf(c, events), cwd: c?.cwd || os.homedir(), events, ...(over ? {} : { transcriptSeq: lines }) }) as AntigravitySession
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
        title: own?.title ?? titleOf(c),
        profile: '',
        cwd: c?.cwd || own?.cwd || os.homedir(),
        state: c?.state ?? 'idle',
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
    return [...this.records.all().values()]
      .filter((c) => c.parent === null && c.steps > 0 && c.cwd !== '' && !here.has(c.id) && this.records.writtenAt(c.id) > 0)
      .sort((a, b) => b.at - a.at)
      .map((c): PastSession & Listed => {
        const line = this.lineOf(c.id)
        return { id: c.id, title: titleOf(c), cwd: c.cwd, profile: '', updatedAt: c.at, ...(line ? { line } : {}) }
      })
  }

  /** The last thing it said. */
  private lineOf(conversation: string): SessionLine | undefined {
    const at = this.records.writtenAt(conversation)
    const known = this.lines.get(conversation)
    if (known?.at === at) return known.line
    const said = this.records.read(conversation, false).events.findLast((e) => e.event.kind === 'assistant_text')
    const line = said?.event.kind === 'assistant_text' ? { kind: 'said' as const, text: shorten(plain(said.event.text), 160), at: said.ts } : undefined
    this.lines.set(conversation, { at, ...(line ? { line } : {}) })
    return line
  }

  feed(id: string, agent?: string): AgyFeed | null {
    const conversation = this.conversationOf(id)
    if (agent !== undefined && !this.subagents(id).some((a) => a.id === agent)) return null
    return this.records.feed(agent ?? conversation)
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
    if (wait && this.records.of(conversation)?.state !== 'idle') return void this.whenDone(conversation)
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
      still = this.records.of(conversation)?.state === 'idle' ? still + 1 : 0
    }
    await this.move(conversation).catch((err: unknown) => console.warn(`[antigravity] a session couldn’t be moved here: ${err instanceof Error ? err.message : String(err)}`))
  }

  private async move(conversation: string): Promise<void> {
    const { tickMs = 100, endMs = 10_000, end = (pid: number) => void process.kill(pid, 'SIGTERM'), alive = isAlive } = this.opts
    try {
      const there = this.outside(true).filter((p) => p.conversation === conversation)
      for (const p of there) end(p.pid)
      // it lets go of the conversation before it is done with it
      for (const until = Date.now() + endMs; there.some((p) => alive(p.pid)); await nap(tickMs)) if (Date.now() > until) throw new BusyError('Antigravity didn’t end in its terminal. End it there with /exit.')
      this.processes(true)
      if (this.ours(conversation)) await this.ours(conversation)!.follow()
      else this.bring(conversation, true)
      this.away.delete(conversation)
    } finally {
      this.taking.delete(conversation)
    }
  }
}

const titleOf = (c: Conversation | undefined, events: EventEnvelope[] = []): string => {
  const first = events.find((e) => e.event.kind === 'user')?.event
  const title = c?.title || (first?.kind === 'user' && first.text.split('\n')[0].trim()) || c?.cwd.split('/').at(-1) || 'Antigravity'
  return title.length > 60 ? `${title.slice(0, 57)}…` : title
}
