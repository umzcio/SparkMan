import type { AgentEvent, EventEnvelope, Listed, PastSession, SessionLine, SubagentInfo, TerminalSession } from '../../src/host-sessions/protocol.ts'
import { BusyError, type HostSession } from '../host-sessions/host-session.ts'
import type { SessionStore } from '../host-sessions/store.ts'
import { plain, shorten } from '../notices/text.ts'
import { CodexFeed } from './feed.ts'
import type { CodexHost } from './host.ts'
import { listTurns } from './past-items.ts'
import type { CodexProcess } from './processes.ts'
import type { CodexSession } from './session.ts'
import type { ListedThread, Turn } from './types.ts'

export interface CodexElsewhereOptions {
  host: CodexHost
  store: SessionStore
  /** those in terminals that work without the service */
  processes: () => CodexProcess[]
  end?: (pid: number) => void
  alive?: (pid: number) => boolean
  tickMs?: number
  /** how long to wait before a new one is opened again */
  openMs?: number
  /** how long one may take to end */
  endMs?: number
  /** how long the lists are kept fresh after somebody has looked at them */
  wantedMs?: number
}

const PAGE = 100
const FIRST_PAGES = 5
const ALL_MS = 60_000
/** how many last words are looked up at a time, and for how many sessions */
const LINES = { atOnce: 10, most: 80 }
const FEEDS = 50
const OPENS = 5

const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err))
const isAgent = (t: ListedThread) => t.parentThreadId !== null || typeof t.source === 'object'

/** The quick list only has the parent in what it says about where a thread came from. */
const withParent = (t: ListedThread): ListedThread => {
  if (t.parentThreadId || typeof t.source !== 'object') return t
  const by = (t.source.subAgent as { thread_spawn?: { parent_thread_id?: string } } | undefined)?.thread_spawn
  return { ...t, parentThreadId: by?.parent_thread_id ?? null }
}

/** Codex has a word for one that ended before its time; one that another program is at work on has it, too, but no end. */
const atWork = (turn: Turn | undefined): boolean => turn !== undefined && (turn.status === 'inProgress' || (turn.status === 'interrupted' && !turn.completedAt))

const titleOf = (t: ListedThread | undefined): string => {
  const title = (t?.name || t?.preview.trim().split('\n')[0] || '').trim()
  return title.length > 60 ? `${title.slice(0, 57)}…` : title || 'New session'
}

/** Which call started which subagent: what came of the call names it. */
const spawnedIn = (events: EventEnvelope[]): Map<string, string> =>
  new Map(events.flatMap(({ event: e }: { event: AgentEvent }) => (e.kind === 'tool_result' && String(e.content).startsWith('Started ') ? [...String(e.content).matchAll(/[\w-]{20,}/g)].map(([id]): [string, string] => [id, e.toolUseId]) : [])))

/**
 * The Codex sessions on this host that nobody started here. A `codex` in a terminal joins the service by itself, so what
 * is said there comes in like everything else; one that works without the service is read along with, and can be moved here.
 */
export class CodexElsewhere {
  private readonly opts: CodexElsewhereOptions
  private readonly host: CodexHost
  private readonly store: SessionStore
  private threads = new Map<string, ListedThread>()
  private agents = new Map<string, ListedThread>()
  private there: CodexProcess[] = []
  private away = new Set<string>()
  private readonly work = new Map<string, boolean>()
  private readonly lines = new Map<string, { at: number; line?: SessionLine }>()
  private readonly feeds = new Map<string, CodexFeed>()
  private readonly taking = new Set<string>()
  private readonly bringing = new Set<string>()
  private wantedAt = 0
  private allAt = 0
  private looking: Promise<void> | null = null

  constructor(opts: CodexElsewhereOptions) {
    this.opts = opts
    this.host = opts.host
    this.store = opts.store
  }

  private ours(threadId: string): CodexSession | null {
    const known = this.store.list().find((s) => s.threadId === threadId)
    return known ? (this.store.get(known.id) as CodexSession) : null
  }

  private threadOf(id: string): string {
    return this.store.list().find((s) => s.id === id)?.threadId ?? id
  }

  private outside(): CodexProcess[] {
    return this.there.filter((p) => this.threads.has(p.threadId))
  }

  /** Keeps the lists up to date for as long as somebody looks at them, and notices what terminals begin and leave. */
  watch(): () => void {
    void this.look().catch(() => undefined)
    const timer = setInterval(() => void this.look().catch(() => undefined), this.opts.tickMs ?? 2000)
    timer.unref()
    return () => clearInterval(timer)
  }

  look(): Promise<void> {
    this.looking ??= this.doLook().finally(() => (this.looking = null))
    return this.looking
  }

  private async doLook(): Promise<void> {
    this.there = this.opts.processes()
    const wanted = Date.now() - this.wantedAt < (this.opts.wantedMs ?? 30_000)
    if (this.allAt === 0 || wanted || this.there.length > 0) await this.refresh()
    const now = new Set(this.outside().map((p) => p.threadId))
    for (const id of this.away) if (!now.has(id)) this.ours(id)?.follow().catch((err: unknown) => console.warn(`[codex] a session couldn’t be followed again: ${reason(err)}`))
    this.away = now
  }

  private async fetch(sourceKinds: string[] | null, pages: number): Promise<ListedThread[]> {
    const out: ListedThread[] = []
    for (let cursor: string | null = null, n = 0; n < pages; n++) {
      const page: { data: ListedThread[]; nextCursor?: string | null } = await this.host.request('thread/list', { limit: PAGE, sortKey: 'updated_at', sortDirection: 'desc', useStateDbOnly: true, ...(sourceKinds ? { sourceKinds } : {}), ...(cursor ? { cursor } : {}) })
      out.push(...page.data)
      cursor = page.nextCursor ?? null
      if (!cursor) break
    }
    return out
  }

  private async refresh(): Promise<void> {
    // now and then all of them: some may be gone
    const all = Date.now() - this.allAt > ALL_MS
    const [threads, agents] = await Promise.all([this.fetch(null, all ? FIRST_PAGES : 1), this.fetch(['subAgentThreadSpawn'], all ? FIRST_PAGES : 1)])
    const into = (old: Map<string, ListedThread>, now: ListedThread[]) => new Map([...(all ? [] : old), ...now.map((t): [string, ListedThread] => [t.id, t])])
    this.threads = into(this.threads, threads.filter((t) => !t.ephemeral && !isAgent(t)))
    this.agents = into(this.agents, agents.map(withParent))
    if (all) this.allAt = Date.now()
    const outside = this.outside().map((p) => p.threadId)
    const busy = [...outside, ...outside.flatMap((id) => this.below(id).map((a) => a.id))]
    for (const id of this.work.keys()) if (!busy.includes(id)) this.work.delete(id)
    await Promise.all(busy.map(async (id) => this.work.set(id, atWork((await this.last(id))?.turn))))
    const old = [...this.threads.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, LINES.most).filter((t) => !outside.includes(t.id) && this.lines.get(t.id)?.at !== t.updatedAt && !this.ours(t.id))
    await Promise.all(old.slice(0, LINES.atOnce).map((t) => this.last(t.id)))
  }

  /** Its last turn, and the last thing it said. */
  private async last(id: string): Promise<{ turn: Turn | undefined } | null> {
    const at = (this.threads.get(id) ?? this.agents.get(id))?.updatedAt ?? 0
    try {
      const [turn] = await listTurns(this.host, id, 1)
      const said = (turn as (Turn & { items?: { type: string; text?: string; completedAtMs?: number | null }[] }) | undefined)?.items?.findLast((i) => i.type === 'agentMessage' && i.text)
      this.lines.set(id, { at, ...(said?.text ? { line: { kind: 'said' as const, text: shorten(plain(said.text), 160), at: said.completedAtMs ?? at * 1000 } } : {}) })
      return { turn }
    } catch {
      // one from before Codex kept its turns apart
      this.lines.set(id, { at })
      return null
    }
  }

  /** Keeps a thread here from now on; what was said in it comes as soon as it is followed. */
  private bring(t: ListedThread): CodexSession {
    return this.ours(t.id) ?? (this.store.bring({ id: t.id, threadId: t.id, title: titleOf(t), cwd: t.cwd, events: [] }) as CodexSession)
  }

  /** The service works on a thread that no session here has: somebody uses it in a terminal, or it is a subagent. */
  async found(threadId: string): Promise<void> {
    const known = this.ours(threadId)
    if (known) return known.follow()
    if (this.agents.has(threadId) || this.bringing.has(threadId)) return
    this.bringing.add(threadId)
    try {
      const { thread } = await this.host.request<{ thread: ListedThread }>('thread/read', { threadId, includeTurns: false })
      if (thread.ephemeral) return
      if (isAgent(thread)) return void this.agents.set(threadId, withParent(thread))
      // nothing was said in it yet
      if (!thread.preview && thread.status?.type !== 'active') return
      this.threads.set(threadId, thread)
      const session = this.bring(thread)
      // it is told about a moment before it is written down, and only then can be opened
      for (let left = OPENS; ; left--) {
        try {
          return await session.follow()
        } catch (err) {
          if (left === 0) throw err
          await nap(this.opts.openMs ?? 400)
        }
      }
    } finally {
      this.bringing.delete(threadId)
    }
  }

  /** Why a session can't be used here right now; null when it can. */
  holds(id: string): string | null {
    const threadId = this.threadOf(id)
    return this.outside().some((p) => p.threadId === threadId) ? 'This session is open in a terminal on the host. Go on there, or take it over.' : null
  }

  list(): TerminalSession[] {
    this.wantedAt = Date.now()
    return this.outside().map(({ threadId }): TerminalSession => {
      const own = this.ours(threadId)?.summary
      const t = this.threads.get(threadId)!
      const line = this.lines.get(threadId)?.line
      return {
        id: own?.id ?? threadId,
        title: own?.title ?? titleOf(t),
        profile: '',
        cwd: t.cwd,
        state: this.work.get(threadId) ? 'working' : 'idle',
        since: t.updatedAt * 1000,
        subagents: this.running(threadId),
        taking: this.taking.has(threadId),
        ...(line ? { line } : {}),
      }
    })
  }

  /** Those that ended, or that nobody has open. */
  past(): PastSession[] {
    this.wantedAt = Date.now()
    const here = new Set([...this.store.list().flatMap((s) => s.threadId ?? []), ...this.there.map((p) => p.threadId)])
    return [...this.threads.values()]
      .filter((t) => !here.has(t.id) && t.preview !== '' && t.status?.type !== 'active')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((t): PastSession & Listed => {
        const line = this.lines.get(t.id)?.line
        return { id: t.id, title: titleOf(t), cwd: t.cwd, profile: '', updatedAt: t.updatedAt * 1000, ...(line ? { line } : {}) }
      })
  }

  feed(id: string, agent?: string): CodexFeed | null {
    const threadId = agent ?? this.threadOf(id)
    if (agent !== undefined ? !this.below(this.threadOf(id)).some((a) => a.id === agent) : !this.threads.has(threadId)) return null
    let feed = this.feeds.get(threadId)
    if (!feed) {
      feed = new CodexFeed(this.host, threadId, () => this.up(threadId))
      this.feeds.set(threadId, feed)
      // the ones that were read first go first
      if (this.feeds.size > FEEDS) this.feeds.delete(this.feeds.keys().next().value!)
    }
    return feed
  }

  /** Whether something can still be at work on a thread. */
  private up(threadId: string): boolean {
    const t = this.agents.get(threadId) ?? this.threads.get(threadId)
    if (t?.status?.type === 'active' || this.there.some((p) => p.threadId === threadId)) return true
    return t?.parentThreadId ? this.there.some((p) => p.threadId === this.rootOf(t)) : false
  }

  private rootOf(t: ListedThread): string | null {
    let at: ListedThread | undefined = t
    for (let deep = 0; at?.parentThreadId && deep < 6; deep++) {
      const up = this.agents.get(at.parentThreadId)
      if (!up) return at.parentThreadId
      at = up
    }
    return null
  }

  /** The subagents of a thread, and theirs. */
  private below(threadId: string, deep = 0): ListedThread[] {
    if (deep > 5) return []
    return [...this.agents.values()].filter((a) => a.parentThreadId === threadId).flatMap((a) => [a, ...this.below(a.id, deep + 1)])
  }

  subagents(id: string): SubagentInfo[] {
    this.wantedAt = Date.now()
    const threadId = this.threadOf(id)
    const agents = this.below(threadId)
    if (agents.length === 0) return []
    const calls = spawnedIn(this.ours(threadId)?.allEvents() ?? this.feeds.get(threadId)?.eventsAfter(0) ?? [])
    return agents
      .map((a): SubagentInfo => {
        const call = calls.get(a.id)
        const running = a.status?.type === 'active' || (this.work.get(a.id) === true && this.up(a.id))
        return { id: a.id, name: a.name || a.preview.trim().split('\n')[0].slice(0, 80) || a.agentNickname || 'Subagent', type: a.agentRole ?? a.agentNickname ?? '', ...(a.model ? { model: a.model } : {}), state: running ? 'running' : 'done', startedAt: a.createdAt * 1000, lastAt: a.updatedAt * 1000, ...(call ? { toolUseId: call } : {}) }
      })
      .sort((a, b) => b.startedAt - a.startedAt)
  }

  running(id: string): number {
    return this.subagents(id).filter((a) => a.state === 'running').length
  }

  /** Goes on here with one that ended. */
  resume(id: string): HostSession {
    const t = this.past().some((s) => s.id === id) ? this.threads.get(id) : undefined
    if (!t) throw new BusyError('This session isn’t among the earlier ones any more.')
    const session = this.bring(t)
    session.follow().catch((err: unknown) => console.warn(`[codex] an earlier session couldn’t be opened: ${reason(err)}`))
    return session
  }

  /** Ends one in its terminal and goes on with it here, at once or when it is done. */
  async take(id: string, wait: boolean): Promise<void> {
    const threadId = this.threadOf(id)
    await this.look()
    if (!this.outside().some((p) => p.threadId === threadId)) throw new BusyError('This session isn’t in a terminal any more.')
    this.taking.add(threadId)
    if (wait && this.work.get(threadId)) return void this.whenDone(threadId)
    await this.move(threadId)
  }

  cancel(id: string): void {
    this.taking.delete(this.threadOf(id))
  }

  private async whenDone(threadId: string): Promise<void> {
    // it is quiet for a moment between two turns, too
    for (let still = 0; still < 2; ) {
      await nap(Math.min(this.opts.tickMs ?? 1000, 1000))
      if (!this.taking.has(threadId)) return
      await this.look().catch(() => undefined)
      if (!this.there.some((p) => p.threadId === threadId)) return void this.taking.delete(threadId)
      still = this.work.get(threadId) ? 0 : still + 1
    }
    await this.move(threadId).catch((err: unknown) => console.warn(`[codex] a session couldn’t be moved here: ${reason(err)}`))
  }

  private async move(threadId: string): Promise<void> {
    const { endMs = 10_000, end = (pid: number) => void process.kill(pid, 'SIGTERM'), alive = isAlive } = this.opts
    try {
      const there = this.opts.processes().filter((p) => p.threadId === threadId)
      for (const p of there) end(p.pid)
      // only one at a time can write to a thread
      for (const until = Date.now() + endMs; there.some((p) => alive(p.pid)); await nap(100)) if (Date.now() > until) throw new BusyError('Codex didn’t end in its terminal. End it there with /quit.')
      this.there = this.opts.processes()
      this.away.delete(threadId)
      await this.bring(this.threads.get(threadId)!).follow()
    } finally {
      this.taking.delete(threadId)
    }
  }
}
