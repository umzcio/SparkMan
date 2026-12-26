import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isClaudeMode, type AgentEvent, type CreateSessionBody, type EventEnvelope, type HostMode, type SessionSummary, type TmuxWindow } from '../../src/host-sessions/protocol.ts'
import type { HostSession, SessionHooks } from './host-session.ts'
import { lastEvents, Line } from './lines.ts'
import { MarkStore } from './marks.ts'
import { ClaudeSession, type OwnTools } from '../claude/session.ts'
import type { ClaudeProfiles } from '../claude/profiles.ts'
import type { TakenOver } from '../claude/terminals.ts'
import type { Said } from '../claude/transcript.ts'
import type { QueryFn } from '../claude/types.ts'

/** Builds a session for a summary (Codex stores pass one; the default builds a Claude Code session from `queryFn`). */
export type SessionFactory = (summary: SessionSummary, events: EventEnvelope[], hooks: SessionHooks, resumable: boolean) => HostSession

export interface StoreOptions {
  dir: string
  queryFn?: QueryFn
  factory?: SessionFactory
  defaultCwd: string
  defaultMode?: HostMode
  /** the mode a session saved in an opt-in mode falls back to when this host doesn't allow it */
  allowBypass?: boolean
  model?: string
  /** Claude: the logins sessions can run as */
  profiles?: ClaudeProfiles
  /** Claude: the Claude Code to run */
  executable?: () => string | undefined
  /** Claude: SparkMan's own tools for its sessions */
  tools?: () => OwnTools | null
  /** Claude: the MCP server that has the same ones for terminals */
  terminalTools?: string
  /** hears everything that is kept of a conversation, as it is said */
  onEvent?: (session: SessionSummary, env: EventEnvelope) => void
  now?: () => number
}

export class ForkError extends Error {
  readonly status: 400 | 404 | 409
  constructor(status: 400 | 404 | 409, message: string) {
    super(message)
    this.status = status
  }
}

const SAID = new Set<AgentEvent['kind']>(['user', 'assistant_text', 'thinking', 'tool_use', 'tool_result', 'turn_end'])
/** When a conversation last went on; what this program notes down beside it doesn't count. */
const lastSaid = (events: EventEnvelope[]): number => events.findLast((e) => SAID.has(e.event.kind))?.ts ?? 0

const last = <K extends AgentEvent['kind']>(events: EventEnvelope[], kind: K) => events.findLast((e) => e.event.kind === kind)?.event as Extract<AgentEvent, { kind: K }> | undefined

/** The part of a transcript that isn't in what was kept here. `seq`: how far it had been read the last time. */
function newer(kept: EventEnvelope[], transcript: EventEnvelope[], seq: number): EventEnvelope[] {
  const after = lastSaid(kept)
  const known = new Set(kept.flatMap(({ event: e }) => (e.kind === 'user' && e.uuid ? [e.uuid] : [])))
  const fresh = transcript.filter(({ ts, seq: at, event: e }) => at > seq && ts > after && !(e.kind === 'user' && e.uuid && known.has(e.uuid)))
  // the end of a turn is written down a moment after it was seen here
  const first = fresh.findIndex((e) => e.event.kind !== 'turn_end' && e.event.kind !== 'checkpoint')
  return first < 0 ? [] : fresh.slice(first)
}

/** Session index + per-session JSONL event logs on disk; live sessions in memory. */
export class SessionStore {
  /** what people did with these and the agent's other sessions in the list */
  readonly marks: MarkStore
  private readonly opts: StoreOptions
  private readonly index = new Map<string, SessionSummary>()
  private readonly live = new Map<string, HostSession>()
  /** those that a list has asked for */
  private readonly lines = new Map<string, Line>()

  constructor(opts: StoreOptions) {
    this.opts = opts
    mkdirSync(opts.dir, { recursive: true })
    this.marks = new MarkStore(path.join(opts.dir, 'marks.json'), opts.now)
    const indexPath = this.indexPath()
    if (existsSync(indexPath)) {
      const saved = JSON.parse(readFileSync(indexPath, 'utf8')) as SessionSummary[]
      // nothing is running after a restart
      for (const s of saved) this.index.set(s.id, { ...s, showThinking: s.showThinking ?? true, options: s.options ?? {}, state: 'idle' })
    }
  }

  list(): SessionSummary[] {
    return [...this.index.values()].map((s) => ({ ...s })).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  create(body: CreateSessionBody = {}): HostSession {
    const now = (this.opts.now ?? Date.now)()
    const profile = body.profile ?? this.opts.profiles?.list()[0]?.name
    const summary: SessionSummary = {
      ...this.blank(randomUUID(), body.cwd?.trim() || this.opts.defaultCwd, now),
      ...(body.mode ? { mode: body.mode } : {}),
      ...(body.model ? { model: body.model } : {}),
      options: body.options ?? {},
      ...(profile ? { profile } : {}),
    }
    this.index.set(summary.id, summary)
    const session = this.makeSession(summary, [], false)
    this.saveIndex()
    return session
  }

  private blank(id: string, cwd: string, now: number): SessionSummary {
    return { id, title: 'New session', cwd, model: null, mode: this.opts.defaultMode ?? 'default', state: 'idle', createdAt: now, updatedAt: now, costUsd: 0, showThinking: true, options: {} }
  }

  /**
   * Branch a new session off `parentId` at the turn that ended with assistant message `atUuid`.
   * The transcript up to that turn is copied; the SDK forks its own transcript on the first start.
   */
  fork(parentId: string, atUuid: string): HostSession {
    const parent = this.get(parentId)
    if (!parent) throw new ForkError(404, 'Unknown session')
    if (parent.summary.forkAt) throw new ForkError(409, 'Send a message in this fork before forking it again')
    const events = parent.allEvents()
    const at = events.findIndex((e) => e.event.kind === 'checkpoint' && e.event.assistantUuid === atUuid)
    if (at < 0) throw new ForkError(400, 'Unknown fork point')
    const end = events.findIndex((e, i) => i > at && e.event.kind === 'turn_end')
    const kept = events.slice(0, end < 0 ? at + 1 : end + 1).filter((e) => e.event.kind !== 'status' && e.event.kind !== 'profile' && e.event.kind !== 'queued')
    const now = (this.opts.now ?? Date.now)()
    const { tmux: _, inTerminal: __, transcriptSeq: ___, starting: ____, ...from } = parent.summary
    const summary: SessionSummary = {
      ...from,
      // bypass is never inherited silently: the fork starts in default unless this host allows bypass
      mode: parent.summary.mode === 'bypassPermissions' && this.opts.allowBypass !== true ? 'default' : parent.summary.mode,
      id: randomUUID(),
      title: `${parent.summary.title} (fork)`,
      state: 'idle',
      createdAt: now,
      updatedAt: now,
      costUsd: 0,
      forkedFrom: parent.id,
      forkAt: atUuid,
    }
    this.index.set(summary.id, summary)
    writeFileSync(this.logPath(summary.id), kept.map((e) => `${JSON.stringify(e)}\n`).join(''))
    const session = this.makeSession(summary, kept, false)
    this.saveIndex()
    return session
  }

  get(id: string): HostSession | null {
    const live = this.live.get(id)
    if (live) return live
    const summary = this.index.get(id)
    if (!summary) return null
    const events = this.readEvents(id)
    // a session with any persisted assistant activity has an SDK transcript to resume
    const resumable = events.some((e) => e.event.kind === 'session' || e.event.kind === 'assistant_text' || e.event.kind === 'turn_end' || (e.event.kind === 'notice' && e.event.source === 'terminal'))
    return this.makeSession(summary, events, resumable)
  }

  has(id: string): boolean {
    return this.index.has(id)
  }

  /** The folder with what came with a session's messages. */
  filesDir(id: string): string {
    return path.join(this.opts.dir, 'files', id)
  }

  /** What only a running session knows: whether something waits for an answer, and since when its process runs. */
  activity(id: string): HostSession['activity'] {
    return this.live.get(id)?.activity ?? { asks: false, since: null, tasks: 0 }
  }

  /** What a session did and said last. */
  lineOf(id: string): Line {
    let line = this.lines.get(id)
    if (!line) {
      line = new Line()
      for (const e of lastEvents(this.logPath(id))) line.next(e)
      this.lines.set(id, line)
    }
    return line
  }

  /** Another name for a session; false when there is none by that id. */
  rename(id: string, title: string): boolean {
    const summary = this.index.get(id)
    if (!summary) return false
    summary.title = title
    this.saveIndex()
    return true
  }

  /** A session is about to come here from a terminal: keep it, so that it is found again even when that fails half-way. */
  expect(from: Omit<TakenOver, 'events'>): void {
    if (this.index.has(from.id)) return this.leave(from.id, from.tmux)
    const now = (this.opts.now ?? Date.now)()
    this.index.set(from.id, { ...this.blank(from.id, from.cwd, now), title: from.title, profile: from.profile, inTerminal: true, ...(from.tmux ? { tmux: from.tmux } : {}) })
    this.saveIndex()
  }

  /**
   * Catch up with what was said in a terminal, also when nobody looked at the time. `events`: its transcript;
   * `terminal`: the last thing in there that was said in a terminal.
   */
  catchUp(id: string, events: EventEnvelope[], terminal: Said = { ts: 0, seq: 0 }): void {
    const known = this.index.get(id)
    if (!known || known.state === 'running') return
    if (!known.inTerminal && (terminal.seq <= (known.transcriptSeq ?? 0) || terminal.ts <= lastSaid(this.get(id)?.allEvents() ?? []))) return
    const { title, cwd, tmux } = known
    this.adopt({ id, title, cwd, profile: known.profile ?? this.opts.profiles?.list()[0]?.name ?? 'claude', ...(tmux ? { tmux } : {}), events })
  }

  /** Keeps a session that an agent's own records have, with what was said in it. */
  bring(from: Pick<SessionSummary, 'id' | 'title' | 'cwd' | 'threadId' | 'transcriptSeq'> & { events: EventEnvelope[] }): HostSession {
    const { events, ...known } = from
    const now = (this.opts.now ?? Date.now)()
    const summary: SessionSummary = { ...this.blank(from.id, from.cwd, events[0]?.ts ?? now), ...known, updatedAt: events.at(-1)?.ts ?? now }
    this.index.set(from.id, summary)
    writeFileSync(this.logPath(from.id), events.map((e) => `${JSON.stringify(e)}\n`).join(''))
    this.lines.delete(from.id)
    const session = this.makeSession(summary, [...events], true)
    this.saveIndex()
    return session
  }

  /** Go on here with a session that was in a terminal. What was kept of it stays; what was said there since is added. */
  adopt(from: TakenOver): HostSession {
    const now = (this.opts.now ?? Date.now)()
    // first: it may have a last word for the log. Whoever follows it comes back a moment later, for the new one
    this.live.get(from.id)?.close()
    const known = this.index.get(from.id)
    const before = this.live.get(from.id)?.allEvents() ?? this.readEvents(from.id)
    const said = before.length > 0 ? newer(before, from.events, known?.transcriptSeq ?? 0) : from.events
    const { inTerminal: _, tmux: __, starting: ___, ...kept } = known ?? this.blank(from.id, from.cwd, now)
    const mode = (said.length > 0 ? last(from.events, 'mode')?.mode : undefined) ?? kept.mode
    const transcriptSeq = from.events.at(-1)?.seq ?? kept.transcriptSeq
    const summary: SessionSummary = {
      ...kept,
      title: before.length > 0 && kept.title !== 'New session' ? kept.title : from.title,
      cwd: from.cwd,
      profile: from.profile,
      mode: isClaudeMode(mode) && (mode !== 'bypassPermissions' || this.opts.allowBypass === true) ? mode : (this.opts.defaultMode ?? 'default'),
      model: last(said, 'model')?.model ?? kept.model,
      state: 'idle',
      updatedAt: now,
      ...(transcriptSeq === undefined ? {} : { transcriptSeq }),
      ...(from.tmux ? { tmux: from.tmux } : {}),
    }
    // a tool that was at work when the terminal's process ended has no result any more
    const answered = new Set(said.flatMap(({ event: e }) => (e.kind === 'tool_result' ? [e.toolUseId] : [])))
    const cut = said.flatMap(({ event: e }): AgentEvent[] => (e.kind === 'tool_use' && !answered.has(e.toolUseId) ? [{ kind: 'tool_result', toolUseId: e.toolUseId, content: 'Stopped', isError: true }] : []))
    const shownMode = last([...before, ...said], 'mode')?.mode
    const news: AgentEvent[] = [
      ...cut,
      // the mode it goes on in, when what was said last isn't it
      ...(shownMode !== undefined && shownMode !== summary.mode ? [{ kind: 'mode' as const, mode: summary.mode }] : []),
      ...(before.length > 0 && kept.profile !== from.profile ? [{ kind: 'profile' as const, profile: from.profile }] : []),
      // nothing happened to one that went to a terminal and came back without a word
      ...(said.length > 0 ? [{ kind: 'notice' as const, level: 'info' as const, source: 'terminal', text: from.past ? 'Resumed here' : from.tmux ? `Taken over from tmux ${from.tmux.session}` : 'Taken over from the terminal' }] : []),
    ]
    // the numbers go on: a page that has the conversation open only needs what is new
    const start = before.at(-1)?.seq ?? 0
    const added = [...said, ...news.map((event) => ({ ts: now, event }))].map((e, i) => ({ ...e, seq: start + i + 1 }))
    this.index.set(from.id, summary)
    appendFileSync(this.logPath(from.id), added.map((e) => `${JSON.stringify(e)}\n`).join(''))
    this.lines.delete(from.id)
    const session = this.makeSession(summary, [...before, ...added], true)
    this.saveIndex()
    return session
  }

  /** The session went on in a terminal: no process of ours may touch it until it comes back. */
  leave(id: string, tmux?: TmuxWindow, starting = false): void {
    const summary = this.index.get(id)
    if (!summary || (summary.inTerminal && !tmux)) return
    this.live.get(id)?.close()
    this.live.delete(id)
    this.index.set(id, { ...summary, state: 'idle', inTerminal: true, ...(tmux ? { tmux } : {}), ...(starting ? { starting } : {}) })
    this.saveIndex()
  }

  /** The start in tmux that `leave` was told about is over. */
  started(id: string): void {
    const summary = this.index.get(id)
    if (!summary?.starting) return
    delete summary.starting
    this.saveIndex()
  }

  /** Somebody went on with these in a terminal: leave them to that, except one that is at work here right now. */
  yieldTo(open: Set<string>): void {
    for (const s of [...this.index.values()]) if (open.has(s.id) && s.state !== 'running') this.leave(s.id)
  }

  closeAll(): void {
    for (const s of this.live.values()) s.close()
    this.saveIndex()
  }

  private makeSession(summary: SessionSummary, events: EventEnvelope[], resumable: boolean): HostSession {
    const hooks: SessionHooks = {
      now: this.opts.now,
      persist: (id, env) => {
        appendFileSync(this.logPath(id), `${JSON.stringify(env)}\n`)
        this.lines.get(id)?.next(env)
        const its = this.index.get(id)
        if (its) this.opts.onEvent?.(its, env)
      },
      onChange: () => this.saveIndex(),
    }
    let session: HostSession
    if (this.opts.factory) session = this.opts.factory(summary, events, hooks, resumable)
    else {
      if (!this.opts.queryFn) throw new Error('SessionStore needs a queryFn or a factory')
      session = new ClaudeSession(summary, events, { ...hooks, queryFn: this.opts.queryFn, model: this.opts.model, profiles: this.opts.profiles, executable: this.opts.executable, tools: this.opts.tools, terminalTools: this.opts.terminalTools, allowBypass: this.opts.allowBypass === true, filesDir: this.filesDir(summary.id) }, resumable)
    }
    this.live.set(summary.id, session)
    return session
  }

  private readEvents(id: string): EventEnvelope[] {
    const p = this.logPath(id)
    if (!existsSync(p)) return []
    return readFileSync(p, 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as EventEnvelope]
        } catch {
          return [] // tolerate a torn final line
        }
      })
  }

  private saveIndex(): void {
    writeFileSync(this.indexPath(), JSON.stringify([...this.index.values()], null, 2))
  }

  private indexPath(): string {
    return path.join(this.opts.dir, 'sessions.json')
  }

  private logPath(id: string): string {
    return path.join(this.opts.dir, `${id}.jsonl`)
  }
}
