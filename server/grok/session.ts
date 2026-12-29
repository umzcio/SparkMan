import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  isGrokMode,
  isLiveOnly,
  ON_SCREEN,
  type AgentEvent,
  type AlwaysAllow,
  type Capabilities,
  type ContextUsage,
  type Effort,
  type EventEnvelope,
  type GrokMode,
  type HostMode,
  type ImageAttachment,
  type McpActionBody,
  type McpServerInfo,
  type PermissionDecisionBody,
  type PlanUsage,
  type PluginInfo,
  type RewindResult,
  type SessionState,
  type SessionSummary,
  type TakenBack,
  type TaskStatus,
  type UserMessage,
} from '../../src/host-sessions/protocol.ts'
import { asWritten } from '../../src/host-sessions/shell.ts'
import { AcpClient, AcpError } from '../host-sessions/acp.ts'
import { withFiles, type SavedFile } from '../host-sessions/files.ts'
import { BusyError, UnsupportedError, type HostSession, type SessionHooks } from '../host-sessions/host-session.ts'
import { picks } from '../host-sessions/picks.ts'
import { squeeze } from '../host-sessions/tui.ts'
import { HELLO, isBuiltin, NO_LOGIN, SIGN_IN, toUsage, isHidden, usable, type GrokHost } from './host.ts'
import { checkpoint, isEffort, notice, RecordReader, rewound, SUMMARIZED, wordsOf } from './reader.ts'
import { Follower, type Item, type RecordCall, type Snapshot, type Turn as RecordTurn } from './record.ts'
import type { GrokScreen, ScreenAsk } from './screen.ts'
import { answersFor, goesOn, HELPERS, nameOf, planOf, PLANS, questionsOf, QUESTIONS, toCard, toResult } from './tools.ts'
import type { AcpCall, AcpCommand, AcpDone, AcpOption, AcpPermission, AcpStarted, AcpUpdate, Greeting, GrokGoal, GrokNews, GrokQuestion } from './types.ts'
import type { GrokWindow } from './window.ts'

export interface GrokSessionDeps extends SessionHooks {
  host: GrokHost
  /** where its pictures and files are */
  filesDir?: string
  idleMs?: number
  /** how long a message that was sent in a window may take to get into the conversation */
  arriveMs?: number
  /** how long one that Grok has may take to be read once it is done */
  lateMs?: number
  /** how often its record is looked at while one waits */
  waitMs?: number
}

/** a process takes about 340 MB, and is there again in a second */
const IDLE_MS = 10 * 60_000
/** how long a process may take to save and end, and a window to come up */
const GONE_MS = 6000
const OPEN_MS = 15_000
const ARRIVE_MS = 8000
const LATE_MS = 3000
const WAIT_MS = 150
/** how long one that nobody wants any more may take to turn up again */
const DROP_MS = 1500
/** so long after the first look at another conversation this one is left at the latest */
const OTHER_MS = 10_000
/** what is said in the window is written down sooner than that */
const STRAY_MS = 3000
/** so many looks in a row have to show that it does nothing: it draws its screen and writes its record one after the other */
const STILL = 2
const STILL_UNANSWERED = 8
/** how long it may take to stop what it does */
const STOP_MS = 5000
const RATE_LIMITED = -32003

interface Message {
  uuid: string
  /** as Grok gets it */
  text: string
  images: ImageAttachment[]
  said: UserMessage
  /** when Grok got it, in microseconds: it gets to it at its next step, in a window once it is done */
  passed?: number
}

interface Pending {
  allow: (body: PermissionDecisionBody) => void
  deny: (body: PermissionDecisionBody) => void
  /** nobody answers any more */
  cancel: () => void
  /** its window takes the answer from nobody else */
  onlyThere?: boolean
}

/** What its window asks right now. */
interface Asked {
  key: string
  requestId: string | null
  /** no question it is known to ask, but something is in the way */
  odd?: boolean
}

interface Turn {
  at: number
  steps: number
  stopped: boolean
  /** it wrote something, or did */
  said: boolean
  /** the last thing somebody said to it was no */
  denied: boolean
  /** a command that leaves no message in the conversation */
  quiet: boolean
  error: string | null
  /** the message it ended with, where a fork can begin */
  last: string | null
  retried: boolean
}

interface Task {
  description: string
  /** Grok's own name for it */
  id?: string
  subagent?: string
}

/** A conversation is called after what was said first. */
const shortened = (said: string) => {
  const title = asWritten(said)
  return title.length > 60 ? `${title.slice(0, 57)}…` : title
}
const codeOf = (data: unknown): string | undefined => (typeof data === 'object' && data !== null && 'code' in data ? String(data.code) : undefined)
function reasonOf(err: unknown): string {
  if (!(err instanceof AcpError)) return err instanceof Error ? err.message : String(err)
  if (err.code === NO_LOGIN) return SIGN_IN
  if (codeOf(err.data) === 'held_by_other_process') return 'This session is open in another program right now. Go on there, or close it there first.'
  if (typeof err.data === 'string' && err.data) return err.code === RATE_LIMITED ? err.data : `${err.message}: ${err.data}`
  return err.message
}
const ENDS: Record<string, string> = {
  max_tokens: 'The answer was cut off: it reached the most a model may write at once.',
  max_turn_requests: 'It stopped because it had taken too many steps for one message.',
  refusal: 'The model refused to answer.',
}
const COLORS = ['blue', 'cyan', 'green', 'purple', 'orange', 'gray']
/** What it does about one of these is in no message of the conversation. */
const QUIET = /^\/(?:compact|goal(?: (?:status|pause|clear))?)\s*$/
const isCompact = (text: string) => /^\/compact(?:\s|$)/.test(text)
/** Its own parts of a mode: how it works, and how much it asks about. */
const partsOf = (mode: GrokMode) => ({ agent: mode === 'plan' || mode === 'ask' ? mode : 'default', auto: mode === 'auto-review', never: mode === 'always-approve' })
const ONLY_THERE = 'In tmux, Grok saves a new model as the default for all new sessions, too.'
const FEEDBACK = 'Keep planning, and refine the plan before changing anything.'

/** A conversation with Grok Build on the host: a `grok agent stdio` of its own while it is at work, or the window it is open in, speaking SparkMan's event protocol. */
export class GrokSession implements HostSession {
  readonly summary: SessionSummary
  private readonly deps: GrokSessionDeps
  private readonly events: EventEnvelope[]
  private seq: number
  private readonly listeners = new Map<(env: EventEnvelope) => void, (() => void) | undefined>()
  private readonly pending = new Map<string, Pending>()
  private waiting: Message[] = []
  private client: AcpClient | null = null
  private starting: Promise<AcpClient> | null = null
  private startedAt: number | null = null
  /** what the process is set to */
  private options: AcpOption[] = []
  private set: ReturnType<typeof partsOf> = partsOf('default')
  private commands: readonly AcpCommand[] | null = null
  private turn: Turn | null = null
  /** the message that waits for the process to start */
  private reading: Message | null = null
  /** a prompt it hasn't answered */
  private open = false
  /** its calls that haven't given anything back; `shown` once they have a card */
  private readonly calls = new Map<string, AcpCall & { shown: boolean; denied: boolean }>()
  /** those that were at work when somebody pressed Stop */
  private readonly halted = new Set<string>()
  /** what it writes right now */
  private part: { id: string; thinking: boolean; text: string } | null = null
  /** what goes on in the background, by the call that began it */
  private readonly tasks = new Map<string, Task>()
  private tokens: number
  private used: number
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private lateTimer: ReturnType<typeof setTimeout> | null = null
  private waitTimer: ReturnType<typeof setInterval> | null = null
  /** it was stopped with messages in it, which it goes on with by itself: until that is stopped, too */
  private dropping: { over: Promise<void>; done: () => void } | null = null
  private closing = false
  /** the window it is open in; it has no process here then */
  private window: GrokWindow | null = null
  private reader: RecordReader | null = null
  /** the calls that the page has, and those with a result: a window is read from a point in time on */
  private readonly has = { calls: new Set<string>(), results: new Set<string>() }
  /** a window is on its way: nothing else may go on with the conversation */
  private openingAt = 0
  /** what was sent in the window, and isn't in its record yet */
  private sent: Message[] = []
  private sentAt = 0
  private now_: Snapshot | null = null
  private asked: Asked | null = null
  /** its last plan: its call is over when it asks about it */
  private plan: RecordCall | null = null
  private summarizing = false
  /** how many of its turns are over */
  private ends = 0
  private still = 0
  private strayAt = 0
  private strays = 0
  private leaving = false
  /** the mode it had before its window said another one, and when that was */
  private modeWas: { mode: GrokMode; at: number } | null = null
  /** its mode is being changed in the window */
  private switching = false

  constructor(summary: SessionSummary, events: EventEnvelope[], deps: GrokSessionDeps) {
    this.summary = summary
    this.events = events
    this.deps = deps
    this.seq = events.at(-1)?.seq ?? 0
    this.tokens = 0
    this.used = 0
    for (const { event: e } of events) {
      if (e.kind === 'turn_end') this.tokens = e.tokens ?? this.tokens
      else if (e.kind === 'context') this.used = e.tokens ?? this.used
      else if (e.kind === 'tool_use') this.has.calls.add(e.toolUseId)
      else if (e.kind === 'tool_result') this.has.results.add(e.toolUseId)
      else if (e.kind === 'task' && e.status === 'running') this.tasks.set(e.taskId, { description: e.description })
      else if (e.kind === 'task') this.tasks.delete(e.taskId)
    }
    if (!isGrokMode(summary.mode)) summary.mode = 'default'
    // its own conversation begins with the first message
    if (summary.forkAt) {
      delete summary.threadId
      this.tasks.clear()
    }
  }

  get id(): string {
    return this.summary.id
  }

  private get mode(): GrokMode {
    return isGrokMode(this.summary.mode) ? this.summary.mode : 'default'
  }

  subscribe(fn: (env: EventEnvelope) => void, ended?: () => void): () => void {
    this.listeners.set(fn, ended)
    return () => {
      this.listeners.delete(fn)
    }
  }

  eventsAfter(after: number): EventEnvelope[] {
    return this.events.filter((e) => e.seq > after)
  }

  allEvents(): EventEnvelope[] {
    return [...this.events]
  }

  get activity(): HostSession['activity'] {
    return { asks: this.pending.size > 0, since: this.startedAt, tasks: this.client || this.window ? this.tasks.size : 0 }
  }

  // ---- what somebody does ----

  send(written: string, images: ImageAttachment[] = [], saved: { pictures: string[]; files: SavedFile[] } = { pictures: [], files: [] }): void {
    const trimmed = written.trim()
    const { pictures, files } = saved
    if (!trimmed && images.length + files.length === 0) throw new Error('Message is empty')
    const title = trimmed || files[0]?.name
    if (this.summary.title === 'New session' && title) this.summary.title = shortened(title)
    const said: UserMessage = { text: trimmed, uuid: randomUUID(), ...(images.length ? { images: images.length } : {}), ...(pictures.length ? { pictures } : {}), ...(files.length ? { files: files.map(({ name, size }) => ({ name, size })) } : {}) }
    const m: Message = { uuid: said.uuid!, text: withFiles(trimmed, files), images, said }
    if (this.summary.state === 'running') {
      const { text: _, ...rest } = said
      this.waiting.push(m)
      this.emit({ kind: 'queued', on: true, text: trimmed, message: rest })
      this.passOn()
      return
    }
    this.emit({ kind: 'user', ...said })
    this.setState('running')
    void this.begin(m)
  }

  async takeBack(): Promise<TakenBack> {
    const passed = this.waiting.filter((m) => m.passed)
    if (this.window && passed.length > 0) {
      const came = await this.window.takeBack(passed.length)
      // the last ones come first
      for (const m of passed.slice(passed.length - came)) delete m.passed
    }
    const back = this.waiting.filter((m) => !m.passed).map((m) => m.said)
    if (back.length === 0) throw new BusyError('Grok has it already.')
    this.waiting = this.waiting.filter((m) => m.passed)
    for (const m of back) this.emit({ kind: 'queued', on: false, text: m.text })
    return { text: back.flatMap((m) => m.text || []).join('\n\n'), files: back.flatMap((m) => [...(m.pictures ?? []), ...(m.files ?? []).map((f) => f.name)]) }
  }

  decide(requestId: string, body: PermissionDecisionBody): boolean {
    const p = this.pending.get(requestId)
    if (!p) return false
    if (p.onlyThere) throw new BusyError('Grok takes the answer to this one only in its window in tmux.')
    this.pending.delete(requestId)
    this.emit({ kind: 'permission_resolved', requestId, behavior: body.behavior, ...(body.always && body.behavior === 'allow' ? { always: true } : {}) })
    if (body.behavior === 'allow') p.allow(body)
    else p.deny(body)
    this.passOn()
    return true
  }

  async setMode(mode: HostMode): Promise<void> {
    if (!isGrokMode(mode)) throw new Error(`Unknown mode: ${mode}`)
    // the window says itself which one it is in
    if (this.window) return this.switchThere(this.window, mode)
    this.nowIn(mode)
    // counts at once, in the middle of a turn too
    if (this.client && !this.starting) await this.applyMode(this.client)
  }

  private nowIn(mode: GrokMode): void {
    if (this.summary.mode === mode) return
    this.summary.mode = mode
    this.emit({ kind: 'mode', mode })
    this.changed()
  }

  private async switchThere(window: GrokWindow, mode: GrokMode): Promise<void> {
    this.switching = true
    try {
      await window.setMode(mode)
      this.nowIn(mode)
    } finally {
      this.switching = false
    }
  }

  async setModel(model: string): Promise<void> {
    if (this.window) throw new BusyError(`${ONLY_THERE} If you want that, type /model there.`)
    if (!(await this.deps.host.models()).some((m) => m.value === model)) throw new BusyError('Grok doesn’t offer this model.')
    this.summary.model = model
    this.emit({ kind: 'model', model })
    this.changed()
  }

  async setEffort(effort: Effort): Promise<void> {
    if (this.window) throw new BusyError(`${ONLY_THERE.replace('a new model', 'how hard it thinks')} If you want that, type /effort there.`)
    this.summary.options = { ...this.summary.options, effort }
    this.emit({ kind: 'effort', effort })
    this.changed()
  }

  async setShowThinking(enabled: boolean): Promise<void> {
    this.summary.showThinking = enabled
    this.emit({ kind: 'show_thinking', enabled })
    this.changed()
  }

  async interrupt(): Promise<void> {
    this.readUp()
    const passed = this.waiting.filter((m) => m.passed).length
    if (this.waiting.length > 0) {
      const n = this.waiting.length
      this.waiting = []
      this.emit({ kind: 'queued', on: false })
      this.emit(notice(`Dropped ${n} waiting message${n === 1 ? '' : 's'}.`))
    }
    if (this.window) {
      if (this.turn) this.turn.stopped = true
      // it goes away with what it is about
      this.dropAsked()
      return this.window.stop(passed)
    }
    const { turn, client } = this
    if (!turn || !client) {
      this.dropAsked()
      // it is only starting
      this.reading = null
      return this.end(true)
    }
    turn.stopped = true
    this.dropAsked()
    if (passed > 0) this.drop()
    client.notify('session/cancel', { sessionId: this.summary.threadId })
    for (const until = Date.now() + STOP_MS; this.turn === turn && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20))
    if (this.turn !== turn) return
    // it doesn't listen: the conversation goes on in a new process
    this.stop()
    this.end(true)
  }

  async capabilities(): Promise<Capabilities> {
    const { host } = this.deps
    // it says what it knows along with its models
    const models = await host.models()
    const commands = usable(this.commands ?? host.commands)
    return {
      commands: commands.map((c) => ({ name: c.name, description: c.description ?? '', argumentHint: c.input?.hint ?? '', ...(isBuiltin(c) ? { builtin: true } : {}) })),
      terminalCommands: [],
      skills: commands.filter((c) => !isBuiltin(c)).map((c) => c.name),
      models,
      agents: [],
      account: null,
      outputStyle: null,
    }
  }

  async context(): Promise<ContextUsage> {
    const { host } = this.deps
    const { model, threadId } = this.summary
    const known = model === null ? undefined : (await host.models().catch(() => [])).find((m) => m.value === model)
    const its = this.client && threadId && !this.starting ? await this.client.request<{ result?: { context?: { used?: number; total?: number; usageCategories?: { label: string; tokens: number }[] } } }>('_x.ai/session/info', { sessionId: threadId }).catch(() => null) : null
    const now = its?.result?.context
    const totalTokens = now?.used || this.now_?.used || this.used
    const maxTokens = now?.total || this.now_?.size || (await host.contextOf(model).catch(() => 0))
    const categories = (now?.usageCategories ?? []).filter((c) => c.tokens > 0).map((c, i) => ({ name: c.label, tokens: c.tokens, color: COLORS[i % COLORS.length] }))
    return { model: known?.displayName ?? model ?? 'Grok', totalTokens, maxTokens, percentage: maxTokens > 0 ? (totalTokens / maxTokens) * 100 : 0, categories, memoryFiles: [], mcpTools: [] }
  }

  async planUsage(): Promise<PlanUsage> {
    const [first] = await this.deps.host.plans()
    return first?.usage ?? toUsage(null)
  }

  /** It looks for them when it starts. */
  async reloadSkills(): Promise<string[]> {
    if (this.summary.state === 'idle' && !this.window && this.summary.transcriptSeq === undefined) {
      this.stop()
      await this.ready()
      this.settle()
    }
    return (await this.capabilities()).skills
  }

  async setProfile(): Promise<void> {
    throw new UnsupportedError('Choosing a profile')
  }

  private async mcp<T>(method: string, more: Record<string, unknown> = {}): Promise<T> {
    if (this.window) throw new BusyError(`It is open in ${this.window.name}. Look at them there with /mcps.`)
    const client = await this.ready()
    if (this.summary.state === 'idle') this.settle()
    return client.request<T>(method, { sessionId: this.summary.threadId, session_id: this.summary.threadId, ...more })
  }

  async mcpServers(): Promise<McpServerInfo[]> {
    let its = await this.mcp<McpList>('_x.ai/mcp/list')
    // those that were just started have a moment to come up
    for (let i = 0; i < 20 && its.result.servers.some((s) => s.session?.status === 'initializing'); i++) {
      await new Promise((r) => setTimeout(r, 250))
      its = await this.mcp<McpList>('_x.ai/mcp/list')
    }
    return its.result.servers.map(toServer)
  }

  async mcpAction(name: string, action: McpActionBody['action']): Promise<void> {
    if (name === this.deps.host.lookups?.()?.server.name) throw new BusyError('This one is SparkMan’s own, and always there.')
    if (action !== 'reconnect') return void (await this.mcp('_x.ai/mcp/toggle', { server_name: name, enabled: action === 'enable' }))
    if (this.summary.state !== 'idle') throw new BusyError('Grok is at work. Try it again when it is done.')
    if (!this.window) this.stop()
    await this.mcp('_x.ai/mcp/list')
  }

  async stopTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId)
    if (!task) throw new BusyError('It has ended already.')
    if (this.window) throw new BusyError(`It runs in ${this.window.name}. Stop it there with /tasks.`)
    const { client } = this
    const { threadId: sessionId } = this.summary
    if (client) await (task.subagent ? client.request('_x.ai/subagent/cancel', { sessionId, subagentId: task.subagent }) : client.request('_x.ai/task/kill', { sessionId, taskId: task.id ?? taskId }))
    this.over(taskId, 'stopped')
  }

  async toBackground(toolUseId: string): Promise<boolean> {
    if (this.window) return this.window.toBackground()
    const { client } = this
    if (!client || !this.calls.has(toolUseId)) return false
    await client.request('_x.ai/terminal/background', { sessionId: this.summary.threadId, terminalId: toolUseId })
    return true
  }

  async rewind(): Promise<RewindResult> {
    throw new UnsupportedError('Rewinding files')
  }

  async plugins(): Promise<PluginInfo[]> {
    throw new UnsupportedError('Plugins')
  }

  async pluginAction(): Promise<void> {
    throw new UnsupportedError('Plugins')
  }

  async release(): Promise<void> {
    throw new UnsupportedError('Moving a session to a terminal')
  }

  close(): void {
    // one in a window goes on, with what it waits for
    if (!this.window) this.dropAsked()
    this.closing = true
    if (this.lateTimer) clearTimeout(this.lateTimer)
    this.dropping?.done()
    this.window?.close()
    this.stop()
    const ended = [...this.listeners.values()]
    this.listeners.clear()
    for (const fn of ended) fn?.()
  }

  // ---- the process ----

  private async begin(m: Message): Promise<void> {
    this.reading = m
    try {
      const word = /^\/([\w:.-]+)(?=\s|$)/.exec(m.text)?.[1]
      if (word && isHidden(word, this.commands ?? this.deps.host.commands)) throw new BusyError(`/${word} can only be used in a terminal.`)
      if (word === 'always-approve') throw new BusyError('Pick “Never ask” from the modes instead.')
      // SparkMan was away, and hasn't looked yet
      if (!this.window && this.summary.transcriptSeq !== undefined && !this.opening) await this.follow()
      if (this.opening) throw new BusyError('It is just being opened in tmux. Send it again in a moment.')
      if (this.window) return await this.write(m, word)
      await this.dropping?.over
      const client = await this.ready()
      if (this.reading !== m) return // stopped meanwhile
      await this.configure(client)
      if (this.reading !== m) return
      this.reading = null
      this.turn = this.newTurn(QUIET.test(m.text))
      if (isCompact(m.text)) this.compacting(true)
      this.prompt(client, m)
      this.passOn()
    } catch (err) {
      if (this.reading !== m) return
      this.turn = { ...this.newTurn(), error: reasonOf(err) }
      this.end()
    }
  }

  private newTurn(quiet = false): Turn {
    return { at: this.now(), steps: 0, stopped: false, said: false, denied: false, quiet, error: null, last: null, retried: false }
  }

  private prompt(client: AcpClient, m: Message): void {
    this.open = true
    const done = (stop: AcpDone | null, err: unknown) => {
      if (client !== this.client) return
      this.open = false
      const { turn } = this
      this.counted(stop?._meta)
      if (!turn) return
      if (err) turn.error = reasonOf(err)
      else if (stop?.stopReason === 'cancelled') turn.stopped ||= !turn.denied
      else if (stop && ENDS[stop.stopReason]) this.emit(notice(ENDS[stop.stopReason], 'warning'))
      if (!turn.quiet) turn.last = stop?._meta?.promptId ?? null
      this.end()
    }
    const content = [...(m.text ? [{ type: 'text', text: m.text }] : []), ...m.images.map((i) => ({ type: 'image', mimeType: i.mediaType, data: i.data }))]
    client.request<AcpDone>('session/prompt', { sessionId: this.summary.threadId, prompt: content }, null).then((stop) => done(stop, null), (err: unknown) => done(null, err))
  }

  private counted(its: AcpDone['_meta']): void {
    this.tokens += its?.usage?.totalTokens ?? 0
    if (its?.totalTokens) this.used = its.totalTokens
  }

  private ready(): Promise<AcpClient> {
    this.clearIdleTimer()
    this.catchUp()
    if (this.starting) return this.starting
    if (this.client) return Promise.resolve(this.client)
    const starting = this.start().finally(() => {
      if (this.starting === starting) this.starting = null
    })
    this.starting = starting
    return starting
  }

  private async start(): Promise<AcpClient> {
    const { host } = this.deps
    const { summary } = this
    const { cwd } = summary
    // what went on in the background ended with the process that began it
    for (const id of [...this.tasks.keys()]) this.over(id, 'stopped')
    const its = (sessionId: string | undefined) => sessionId === undefined || !summary.threadId || sessionId === summary.threadId
    const client: AcpClient = new AcpClient('Grok', host.start(cwd), {
      update: (u, sessionId) => client === this.client && (its(sessionId) ? this.onUpdate(u as AcpUpdate) : this.onHelper(u as AcpUpdate, sessionId!)),
      ask: (method, params, answer) => client === this.client && this.onRequest(method, params, answer),
      tell: (method, params) => client === this.client && its((params as { sessionId?: string } | undefined)?.sessionId) && this.onNews(method, params),
      end: (reason) => client === this.client && this.gone(reason),
    })
    this.client = client
    this.startedAt = this.now()
    try {
      const hello = await client.request<Greeting>('initialize', HELLO)
      this.commands = hello._meta?.availableCommands ?? this.commands
      const lookups = host.lookups?.()
      const { auto, never } = (this.set = partsOf(this.mode))
      const how = { cwd, mcpServers: lookups ? [{ env: [], ...lookups.server }] : [], _meta: { autoMode: auto, yoloMode: never } }
      if (summary.forkAt) await this.fork(client, summary.forkAt)
      const kept = summary.threadId
      // all of it is already here: it only has to remember, not to say it again
      const resumed = kept
        ? await client.request<AcpStarted>('session/resume', { sessionId: kept, ...how }).catch((err: unknown) => {
            if (err instanceof AcpError && codeOf(err.data) === 'FS_NOT_FOUND') return null
            throw err
          })
        : null
      const started = resumed ?? (await client.request<AcpStarted>('session/new', how))
      if (!resumed) {
        summary.threadId = started.sessionId
        if (kept && this.events.some((e) => e.event.kind === 'assistant_text')) this.emit(notice('Grok’s own record of this conversation is gone, so it doesn’t remember what was said before.', 'warning'))
      }
      this.options = started.configOptions ?? []
      // which of the two it goes on in is its own
      this.set.agent = (started.modes?.currentModeId as GrokMode | undefined) ?? 'default'
      summary.model ??= this.valueOf('model')
      await this.configure(client)
    } catch (err) {
      if (this.client === client) this.stop()
      throw err
    }
    this.emit({ kind: 'session', cwd, model: summary.model ?? '', mode: this.mode, version: host.version })
    this.changed()
    return client
  }

  /** A conversation of its own with all that was said up to a message of another one. */
  private async fork(client: AcpClient, forkAt: string): Promise<void> {
    const { summary } = this
    const { records } = this.deps.host
    const [parent, message] = forkAt.split('/')
    const turns = records.record(parent).snapshot()?.turns ?? []
    let at = turns.findIndex((t) => t.id === message)
    // what was written while it worked belongs to it
    while (at >= 0 && turns[at + 1]?.request && turns[at + 1].request === turns[at].request) at++
    // it counts the messages; one that it began itself goes along with the one before
    const targetPromptIndex = turns.slice(0, at + 1).filter((t) => !t.own).length - 1
    if (targetPromptIndex < 0) throw new BusyError('Grok doesn’t know this point of the conversation any more.')
    const from = records.of(parent)?.cwd || summary.cwd
    const { newSessionId } = await client.request<{ newSessionId: string }>('_x.ai/session/fork', { sourceSessionId: parent, sourceCwd: from, newCwd: summary.cwd, targetPromptIndex })
    summary.threadId = newSessionId
    delete summary.forkAt
    this.changed()
  }

  private valueOf(id: string): string | null {
    return this.options.find((o) => o.id === id)?.currentValue ?? null
  }

  /** Its settings as they are wanted here. */
  private async configure(client: AcpClient): Promise<void> {
    const { summary } = this
    const set = async (configId: string, value: string) => {
      const { configOptions } = await client.request<{ configOptions?: AcpOption[] }>('session/set_config_option', { sessionId: summary.threadId, configId, value })
      this.options = configOptions ?? this.options.map((o) => (o.id === configId ? { ...o, currentValue: value } : o))
    }
    if (summary.model !== null && summary.model !== this.valueOf('model')) await set('model', summary.model)
    const { effort } = summary.options
    const levels = this.options.find((o) => o.id === 'reasoning_effort')
    if (effort && levels?.currentValue !== effort && levels?.options?.some((o) => o.value === effort)) await set('reasoning_effort', effort)
    await this.applyMode(client)
  }

  private async applyMode(client: AcpClient): Promise<void> {
    const { threadId: sessionId } = this.summary
    const wanted = partsOf(this.mode)
    if (wanted.auto !== this.set.auto || wanted.never !== this.set.never) client.notify('_x.ai/yolo_mode_changed', { sessionId, yolo_mode: wanted.never, auto_mode: wanted.auto })
    const { agent } = this.set
    this.set = wanted
    if (wanted.agent !== agent) await client.request('session/set_mode', { sessionId, modeId: wanted.agent })
  }

  private stop(): void {
    this.clearIdleTimer()
    const { client } = this
    this.forget()
    client?.close()
  }

  private forget(): void {
    this.client = null
    this.dropping?.done()
    if (this.waitTimer) clearInterval(this.waitTimer)
    this.waitTimer = null
    this.startedAt = null
    this.options = []
    this.calls.clear()
    this.open = false
  }

  /** It ended without having been told to. */
  private gone(reason: string): void {
    this.forget()
    this.dropAsked()
    for (const id of [...this.tasks.keys()]) this.over(id, 'stopped')
    for (const m of this.waiting) delete m.passed
    if (!this.turn) return
    this.turn.error = `Grok stopped: ${reason}`
    this.end()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  // ---- turns ----

  /** Gives it what was written while it is at work: it goes on with that in mind after the step it is at. Pictures and commands wait until it is done. */
  private passOn(): void {
    if (this.window) return this.typeOn()
    const { client, turn } = this
    if (!client || !turn || turn.stopped || turn.quiet || this.pending.size > 0) return
    for (const m of this.waiting) {
      if (m.passed) continue
      if (m.text.startsWith('/') || m.images.length > 0) return
      m.passed = Date.now() * 1000
      client.request('_x.ai/interject', { sessionId: this.summary.threadId, text: m.text }).catch(() => {
        // it gets it as a message of its own when this is done
        delete m.passed
      })
    }
    if (this.waitTimer || !this.waiting.some((m) => m.passed)) return
    this.waitTimer = setInterval(() => this.readUp(), this.deps.waitMs ?? WAIT_MS)
    this.waitTimer.unref()
  }

  /** What it has read of that: it says so in its record only. */
  private readUp(): void {
    if (this.window || !this.waitTimer || !this.summary.threadId) return
    const { turns = [] } = this.deps.host.records.record(this.summary.threadId).snapshot() ?? {}
    for (const m of this.waiting.filter((x) => x.passed)) {
      if (!turns.some((t) => t.at >= m.passed! && squeeze(t.text) === squeeze(m.text))) break
      this.flush()
      this.arrived(m)
    }
    if (this.waiting.some((m) => m.passed)) return
    clearInterval(this.waitTimer)
    this.waitTimer = null
  }

  private drop(): void {
    let done = () => {}
    const over = new Promise<void>((resolve) => (done = resolve))
    const dropping = { over, done: () => {
      if (this.dropping === dropping) this.dropping = null
      done()
    } }
    this.dropping = dropping
    setTimeout(dropping.done, DROP_MS).unref()
  }

  private arrived(m: Message): void {
    this.waiting = this.waiting.filter((x) => x !== m)
    this.emit({ kind: 'queued', on: false, text: m.said.text })
    this.emit({ kind: 'user', ...m.said })
  }

  private end(stopped = false): void {
    this.reading = null
    this.readUp()
    this.flush()
    // nobody waits for the answers any more
    this.dropAsked()
    const { turn } = this
    this.turn = null
    if (turn) {
      const halted = turn.stopped || stopped
      for (const id of this.calls.keys()) this.halted.add(id)
      this.calls.clear()
      // a no ends its turn, without a word about it
      if (turn.denied && !turn.error && !halted) this.emit(notice('Grok stopped there. Write what it should do instead.'))
      if (turn.error && !halted) this.emit({ kind: 'error', message: turn.error })
      if (this.used > 0) this.emit({ kind: 'context', tokens: this.used })
      if (turn.last && !halted && !turn.error && this.summary.threadId) this.emit(checkpoint(this.summary.threadId, turn.last))
      this.emit({ kind: 'turn_end', costUsd: 0, durationMs: this.now() - turn.at, isError: turn.error !== null && !halted, numTurns: turn.steps, tokens: this.tokens, ...(halted ? { stopped: true } : {}) })
    }
    if (this.closing) return
    if (this.lateTimer) clearTimeout(this.lateTimer)
    const [m] = this.waiting
    if (!m) return this.settle()
    if (m.passed) return this.late()
    this.arrived(m)
    this.setState('running')
    void this.begin(m)
  }

  /** Grok has the next message, and begins with it by itself: if it doesn't, it is sent once more. */
  private late(): void {
    if (this.window) return this.settle()
    this.lateTimer = setTimeout(() => {
      const [m] = this.waiting
      if (this.turn || this.reading || !m || this.closing) return
      for (const x of this.waiting) delete x.passed
      this.arrived(m)
      void this.begin(m)
    }, this.deps.lateMs ?? LATE_MS)
    this.lateTimer.unref()
  }

  private settle(): void {
    this.setState('idle')
    this.clearIdleTimer()
    // without the process, what goes on in the background is gone
    if (!this.client || this.tasks.size > 0) return
    const timer = setTimeout(() => {
      if (this.idleTimer === timer && this.summary.state === 'idle') this.stop()
    }, this.deps.idleMs ?? IDLE_MS)
    timer.unref()
    this.idleTimer = timer
  }

  /** It does something nobody just asked for, such as going on once something in the background is done. */
  private own(): void {
    if (this.window || this.turn || this.reading) return
    this.clearIdleTimer()
    if (this.lateTimer) clearTimeout(this.lateTimer)
    this.turn = this.newTurn()
    this.setState('running')
  }

  // ---- what goes on in the background ----

  private began(id: string, task: Task, subagentType?: string): void {
    const known = this.tasks.get(id)
    this.tasks.set(id, { ...known, ...task })
    if (!known) this.emit({ kind: 'task', taskId: id, status: 'running', description: task.description, toolUseId: id, ...(subagentType ? { subagentType } : {}) })
  }

  private over(id: string, status: TaskStatus): void {
    const task = this.tasks.get(id)
    if (!task) return
    this.tasks.delete(id)
    this.emit({ kind: 'task', taskId: id, status, description: task.description, toolUseId: id })
    if (this.summary.state === 'idle' && this.client) this.settle()
  }

  // ---- in a terminal ----

  restarting = false
  get windowed(): boolean {
    return this.window !== null
  }

  /** One that didn't come up is given up after a while. */
  private get opening(): boolean {
    return this.openingAt > 0 && Date.now() - this.openingAt < OPEN_MS
  }

  /** Lets go of the conversation, so that a terminal can have it, and says what it is called there. */
  async share(): Promise<string> {
    const { windows, records } = this.deps.host
    if (!windows) throw new UnsupportedError('Opening a session in tmux')
    const { summary } = this
    if (this.window && summary.threadId) return summary.threadId
    if (summary.state === 'running' || this.starting) throw new BusyError('Grok is at work. Open it in tmux when it is done.')
    // the model and how hard it thinks are the conversation's own: they are set before a window has it
    await this.configure(await this.ready())
    const { client } = this
    const id = summary.threadId!
    this.openingAt = Date.now()
    for (const task of [...this.tasks.keys()]) this.over(task, 'stopped')
    this.stop()
    await Promise.race([client?.over, new Promise((resolve) => setTimeout(resolve, GONE_MS).unref())])
    const all = new Follower(records.record(id))
    all.next()
    summary.transcriptSeq = all.place
    windows.prepare(id, this.mode)
    this.changed()
    return id
  }

  /** The conversation is open in a window: SparkMan takes part there, from where it was. */
  async follow(): Promise<void> {
    const { windows } = this.deps.host
    const { threadId } = this.summary
    if (this.window && windows && threadId && !windows.of(threadId)) return this.left()
    if (this.window || this.closing || !windows || !threadId || this.turn || this.starting) return
    if (!windows.of(threadId)) await windows.look(true)
    if (this.window || this.closing) return
    this.summary.transcriptSeq ??= this.known()
    if (!windows.of(threadId)) return this.catchUp()
    if (this.client) this.stop()
    this.reader = new RecordReader(threadId, this.summary.cwd)
    const answers = this.mode === 'ask' && this.openingAt > 0
    const window: GrokWindow | null = windows.join(threadId, this.summary.transcriptSeq, {
      items: (items, now, place) => window === this.window && this.onItems(items, now, place),
      screen: (s) => window === this.window && this.onScreen(s),
      end: () => window === this.window && this.parted(this.restarting ? 'Grok starts anew in its window.' : 'Grok was closed in the terminal. This session goes on here.'),
    })
    if (!window) return
    this.window = window
    this.openingAt = 0
    this.startedAt = this.now()
    Object.assign(this, { asked: null, sent: [], still: 0, strayAt: 0, strays: 0, now_: null })
    this.clearIdleTimer()
    this.emit({ kind: 'commands_changed' })
    this.changed()
    // no option starts it in that one
    if (answers) this.switchThere(window, 'ask').catch((err: unknown) => this.emit(notice(reasonOf(err), 'warning')))
  }

  /** The time up to which its record is in here: somebody can have written in a terminal before anybody looked. */
  private known(): number {
    return (this.events.at(-1)?.ts ?? 0) * 1000 + 999
  }

  /** Somebody goes on with it in a terminal outside tmux: what is said there is added when it comes back. */
  leave(): void {
    if (this.window || !this.deps.host.windows || !this.summary.threadId || this.summary.transcriptSeq !== undefined) return
    this.summary.transcriptSeq = this.known()
    if (this.turn) this.end(true)
    if (this.client) this.stop()
    this.changed()
  }

  /** Grok isn't in its window any more, or has another conversation there. */
  private parted(why: string): void {
    this.window?.close()
    this.window = null
    this.startedAt = null
    this.asked = null
    this.catchUp()
    this.dropAsked()
    for (const id of [...this.tasks.keys()]) this.over(id, 'stopped')
    this.emit(notice(why))
    this.emit({ kind: 'commands_changed' })
    const lost = this.sent.length > 0 && this.turn
    this.sent = []
    for (const m of this.waiting) delete m.passed
    if (this.turn && lost) this.turn.error = 'The message didn’t get into this conversation. Send it again.'
    if (this.turn) this.end(!lost)
    else this.changed()
  }

  /** The window has another conversation open: after /new or /resume there. */
  private async left(): Promise<void> {
    const { windows } = this.deps.host
    const { threadId } = this.summary
    if (!windows || !threadId || this.leaving) return
    this.leaving = true
    try {
      if (await windows.others(threadId)) {
        await windows.look(true)
        // what the window said last was about that one
        if (this.window && this.modeWas && Date.now() - this.modeWas.at < OTHER_MS) this.nowIn(this.modeWas.mode)
        if (this.window) this.parted('Another conversation is open in its window by now. Grok keeps this one there, too: go on there with /resume, or close the window to go on here.')
      } else if (this.turn && this.sent.length > 0) {
        this.sent = []
        this.turn.error = `The message didn’t get into the conversation. Look at ${this.window?.name ?? 'its window'}.`
        this.end()
      }
    } finally {
      this.leaving = false
    }
  }

  /** What was said in a window that is gone, while SparkMan was away. */
  private catchUp(): void {
    const { windows, records } = this.deps.host
    const { transcriptSeq, threadId } = this.summary
    if (transcriptSeq === undefined || !threadId || !windows || this.window || this.opening) return
    const had = this.turn
    this.reader ??= new RecordReader(threadId, this.summary.cwd)
    const follower = new Follower(records.record(threadId), transcriptSeq)
    this.onItems(follower.next(), follower.snapshot, follower.place)
    this.reader = null
    delete this.summary.transcriptSeq
    for (const id of [...this.tasks.keys()]) this.over(id, 'stopped')
    if (!had && this.turn) this.end(true)
  }

  /** Something is being done in the window. */
  private busy(): void {
    if (this.turn || this.reading) return
    this.clearIdleTimer()
    this.turn = this.newTurn()
    this.setState('running')
  }

  /** Types a message into its window. */
  private async write(m: Message, word?: string): Promise<void> {
    if (word && !usable(this.commands ?? this.deps.host.commands).some((c) => c.name === word)) throw new BusyError(`/${word} can only be used in ${this.window!.name}.`)
    this.reading = null
    this.turn = this.newTurn(QUIET.test(m.text))
    if (isCompact(m.text)) this.compacting(true)
    if (!this.turn.quiet) this.sent.push(m)
    await this.type(m)
  }

  private picturesOf(m: Message): string[] {
    const { filesDir } = this.deps
    return filesDir ? (m.said.pictures ?? []).map((p) => path.join(filesDir, p)) : []
  }

  private async type(m: Message): Promise<void> {
    const { turn } = this
    this.sentAt = Date.now()
    try {
      await this.window!.send(m.text, this.picturesOf(m))
      this.sentAt = Date.now()
    } catch (err) {
      if (m.passed) throw err
      this.sent = this.sent.filter((x) => x !== m)
      if (turn && this.turn === turn) {
        turn.error = reasonOf(err)
        this.end()
      }
    }
  }

  /** What was written while it is at work: its window has a queue of its own for that. Its commands wait until it is done. */
  private typeOn(): void {
    if (!this.turn || this.turn.stopped || this.turn.quiet || this.pending.size > 0 || this.asked) return
    for (const m of this.waiting) {
      if (m.passed) continue
      if (m.text.startsWith('/')) return
      m.passed = Date.now() * 1000
      this.type(m).catch(() => {
        // it goes there when it can, at the end of the turn at the latest
        delete m.passed
      })
    }
  }

  /** What its record has got since the last look. */
  private onItems(items: Item[], now: Snapshot | null, place: number): void {
    const { summary } = this
    this.now_ = now
    for (const i of items) this.onItem(i)
    if (now) {
      this.used = now.used || this.used
      if (now.model && now.model !== summary.model) this.emit({ kind: 'model', model: (summary.model = now.model) })
      if (isEffort(now.effort) && now.effort !== summary.options.effort) {
        summary.options = { ...summary.options, effort: now.effort }
        this.emit({ kind: 'effort', effort: now.effort })
      }
    }
    if (items.length === 0) return
    this.strayAt = 0
    this.strays = 0
    this.still = 0
    if (summary.transcriptSeq !== undefined) summary.transcriptSeq = place
    this.changed()
  }

  private onItem(i: Item): void {
    if (i.kind === 'user') return this.onWords(i.turn)
    if (i.kind === 'call' && PLANS.has(i.call.name)) this.plan = i.call
    if (i.kind === 'end') {
      const { turn } = this
      this.ends++
      if (!turn) return
      if (i.cancelled && !turn.denied) turn.stopped = true
      turn.last = i.last
      return this.end()
    }
    if (i.kind === 'rewound') return this.emit(rewound(i.turns))
    if (i.kind === 'summarized') {
      this.compacting(false)
      return this.emit(notice(SUMMARIZED))
    }
    for (const e of this.reader?.read([i], null) ?? []) this.heard(e.event)
  }

  private heard(e: AgentEvent): void {
    if (e.kind === 'tool_use' || e.kind === 'tool_result') {
      const known = e.kind === 'tool_use' ? this.has.calls : this.has.results
      if (known.has(e.toolUseId)) return
      if (e.kind === 'tool_result' && this.asked?.requestId) this.answered()
    }
    if (e.kind === 'task') return e.status === 'running' ? this.began(e.taskId, { description: e.description }, e.subagentType) : this.over(e.taskId, e.status)
    this.busy()
    if (this.turn) this.turn.steps++
    if (e.kind === 'thinking' && !this.summary.showThinking) return
    if (e.kind === 'assistant_text' && this.turn) this.turn.said = true
    this.emit(e)
  }

  /** Somebody wrote something, here or in the window, or Grok went on by itself. */
  private onWords(turn: RecordTurn): void {
    for (const t of turn.tasks) this.over(t.call, t.failed ? 'failed' : 'completed')
    if (turn.own) return this.busy()
    const text = wordsOf(turn)
    const mine = (m: Message) => squeeze(m.text) === squeeze(text)
    const sent = this.sent.find(mine) ?? (this.sent.length === 1 && this.sent[0].text.startsWith('/') ? this.sent[0] : undefined)
    const waited = sent ? undefined : this.waiting.find((m) => m.passed && mine(m))
    if (sent) this.sent = this.sent.filter((m) => m !== sent)
    else if (waited) this.arrived(waited)
    else {
      if (this.summary.title === 'New session' && text) this.summary.title = shortened(asWritten(text).split('\n')[0])
      this.emit({ kind: 'user', text, uuid: turn.id, ...(turn.images > 0 ? { images: turn.images } : {}) })
    }
    this.busy()
  }

  private onScreen(s: GrokScreen): void {
    if (s.settings && !this.switching && s.settings.mode !== this.mode) {
      this.modeWas = { mode: this.mode, at: Date.now() }
      this.nowIn(s.settings.mode)
    }
    // until it is in this conversation, what goes on there can be about another one
    if (this.sent.length > 0) {
      if (Date.now() - this.sentAt > (this.deps.arriveMs ?? ARRIVE_MS)) void this.left()
      return
    }
    const working = s.kind !== 'ask' && s.working
    if ((working || s.kind === 'ask') && !this.turn) return this.reading ? undefined : this.stray()
    if (s.kind === 'ask') this.onAsk(s)
    else if (this.asked && !(this.asked.odd && s.kind === 'other')) this.answered()
    if (working || s.kind === 'ask') {
      this.still = 0
      if (working) this.passOn()
      return
    }
    this.strayAt = 0
    this.strays = 0
    const { turn } = this
    if (!turn) return this.unread(s)
    // it can't be told what goes on there: a list somebody opened, or something it wants
    if (s.kind === 'other') {
      if (++this.still === STILL_UNANSWERED && !turn.stopped) this.onAsk({ kind: 'ask', id: s.id, text: s.text, options: [], away: false }, true)
      return
    }
    if (++this.still < (turn.quiet || turn.stopped || turn.denied || s.failed ? STILL : STILL_UNANSWERED)) return
    if (s.failed && !turn.stopped) turn.error = s.failed.replace(/^Retry failed: (?:\w+: )?/, '')
    else if (turn.quiet) this.compacting(false)
    else if (!turn.said && !turn.stopped && !turn.denied) this.emit(notice(`Grok ended without an answer. ${this.window?.name ?? 'Its window'} may say why.`, 'warning'))
    this.end()
  }

  /** It is done, and has nothing more to read: what it had of this page's was deleted there. */
  private unread(s: GrokScreen): void {
    if (s.kind !== 'box' || s.queued > 0 || !this.waiting.some((m) => m.passed)) return
    if (++this.still < STILL_UNANSWERED) return
    for (const m of this.waiting.filter((x) => x.passed)) this.emit({ kind: 'queued', on: false, text: m.said.text })
    this.waiting = this.waiting.filter((m) => !m.passed)
    this.end()
  }

  /** It works, and nobody here has seen why: SparkMan was away, or it is about another conversation. */
  private stray(): void {
    const { windows } = this.deps.host
    const { threadId } = this.summary
    // its screen can be a moment older than its record
    if (!windows || !threadId || this.leaving || ++this.strays < STILL) return
    this.strayAt ||= Date.now()
    const long = Date.now() - this.strayAt > STRAY_MS
    void windows.others(threadId).then((others) => {
      if (!this.window || this.turn || !this.strayAt) return
      if (!others) this.busy()
      else if (long) void this.left()
    })
  }

  /** What it asks was answered, there or here. */
  private answered(): void {
    const { asked } = this
    this.asked = null
    if (!asked?.requestId || !this.pending.delete(asked.requestId)) return
    this.emit({ kind: 'permission_resolved', requestId: asked.requestId, behavior: 'allow', elsewhere: true })
  }

  private onAsk(s: ScreenAsk, odd = false): void {
    const { cwd } = this.summary
    const made = this.now_?.open ?? []
    // the one it is about says so on the screen: a path, a command, what a subagent is for
    const there = squeeze(s.text)
    const isIts = ({ name, args }: RecordCall) => {
      const { input } = toCard(name, args, cwd)
      return [input.command, input.file_path, HELPERS.has(name) ? input.description : undefined].some((v) => typeof v === 'string' && v !== '' && there.includes(squeeze(v).slice(0, 60)))
    }
    const about = s.plan ? (this.plan ?? undefined) : s.question ? made.find((c) => QUESTIONS.has(c.name)) : made.find(isIts)
    // its questions are one card, whichever of them is on the screen
    // and it asks about the same plan again after every answer that didn't change it
    const key = `${s.question ? 'questions' : s.plan ? `plan ${this.ends}` : s.id} ${about?.id ?? ''}`
    if (this.asked?.key === key) return
    if (this.asked) this.answered()
    this.asked = { key, requestId: null, ...(odd ? { odd } : {}) }
    if (this.turn?.stopped) return
    this.busy()
    const failed = (err: unknown) => {
      this.emit(notice(reasonOf(err), 'warning'))
      // it is asked again if it is still there
      if (this.asked?.key === key) this.asked = null
    }
    const window = this.window!
    const cancel = () => {}
    const press = (pick: RegExp | string) => window.press(s.id, pick)
    const questions = about && s.question ? questionsOf(about.args.questions) : []
    const [yes, no, edits] = [/^Yes(?!.*(?:allow edits|don.t ask))/, /^No\b/, /^Yes, allow edits/]
    const offers = (label: RegExp) => s.options.some((o) => o.key && label.test(o.label))
    const denied = () => this.turn && (this.turn.denied = true)
    if (questions.length > 0 && s.question?.of === questions.length) {
      this.ask(about!.id, 'AskUserQuestion', { questions }, {
        allow: (body) => void window.fill(picks(questions, (body.updatedInput?.answers ?? {}) as Record<string, unknown>)).catch(failed),
        deny: () => void window.skip().catch(failed),
        cancel,
      })
    } else if (s.plan) {
      const allow = async (body: PermissionDecisionBody) => {
        await press('a')
        if (isGrokMode(body.mode)) await this.switchThere(window, body.mode)
      }
      const change = async (how: string) => {
        // it comes back as a message of its own, which is on the card already
        const m: Message = { uuid: randomUUID(), text: how, images: [], said: { text: how } }
        this.sent.push(m)
        this.sentAt = Date.now()
        await window.changePlan(s.id, how).catch((err: unknown) => {
          this.sent = this.sent.filter((x) => x !== m)
          throw err
        })
      }
      this.ask(about?.id ?? '', 'ExitPlanMode', { plan: planOf(String(about?.args.plan ?? s.text)) }, { allow: (body) => void allow(body).catch(failed), deny: (body) => void change(body.message || FEEDBACK).catch(failed), cancel })
    } else if (offers(yes) && offers(no)) {
      const { name, input } = about ? toCard(about.name, about.args, cwd) : { name: ON_SCREEN, input: { text: s.text, description: s.text.split('\n')[0] } }
      const always = offers(edits) ? this.allEdits(input) : undefined
      this.ask(about?.id ?? '', name, input, {
        allow: (body) => void press(body.always && always ? edits : yes).catch(failed),
        deny: () => {
          denied()
          press(no).catch(failed)
        },
        cancel,
      }, always ? { always } : {})
    } else this.ask(about?.id ?? '', ON_SCREEN, { text: [s.text, ...s.options.map((o) => `${o.key}. ${o.label}`)].join('\n'), description: (s.options.length > 0 ? s.text : 'something in its window').split('\n').at(-1) }, { allow: cancel, deny: cancel, cancel, onlyThere: true }, { onlyThere: true })
    this.asked.requestId = [...this.pending.keys()].at(-1) ?? null
  }

  // ---- what it says ----

  private onUpdate(u: AcpUpdate | undefined): void {
    if (this.dropping && !this.turn) return
    switch (u?.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        this.own()
        return this.onText(u.content.text ?? '', u.sessionUpdate === 'agent_thought_chunk')
      case 'tool_call':
      case 'tool_call_update':
        return this.onCall(u)
      case 'available_commands_update':
        // it says the same ones several times over
        if (JSON.stringify(u.availableCommands) === JSON.stringify(this.commands)) return
        this.commands = u.availableCommands
        this.deps.host.commands = u.availableCommands
        return this.emit({ kind: 'commands_changed' })
      case 'current_mode_update': {
        // it leaves the plan by itself once it is told to go ahead
        if (this.starting || u.currentModeId === this.set.agent || !['default', 'plan', 'ask'].includes(u.currentModeId)) return
        const agent = u.currentModeId as GrokMode
        this.set = { ...this.set, agent }
        return this.nowIn(agent !== 'default' ? agent : this.set.never ? 'always-approve' : this.set.auto ? 'auto-review' : 'default')
      }
    }
  }

  /** A subagent's: its first message says which call it is from. */
  private onHelper(u: AcpUpdate | undefined, sessionId: string): void {
    const call = u?.sessionUpdate === 'user_message_chunk' ? (u._meta?.taskCallId ?? u.content._meta?.taskCallId) : undefined
    if (call) this.helped(call, sessionId)
  }

  private helped(call: string, subagent: string): void {
    const known = this.tasks.get(call)
    if (known) return void (known.subagent = subagent)
    const { input } = toCard('Task', this.calls.get(call)?.rawInput ?? {}, this.summary.cwd)
    this.began(call, { description: String(input.description), subagent }, input.subagent_type ? String(input.subagent_type) : undefined)
  }

  private onNews(method: string, params: unknown): void {
    if (method === '_x.ai/agent_host/goal') return this.onGoal(params as GrokGoal)
    // what it hadn't read when it was done is a message of its own
    if (method === '_x.ai/queue/changed') {
      if (!(params as { runningPromptId?: string }).runningPromptId?.startsWith('remote-turn-')) return
      if (this.dropping) this.client?.notify('session/cancel', { sessionId: this.summary.threadId })
      else this.own()
      return
    }
    if (method === '_x.ai/session/prompt_complete') {
      const { promptId, stopReason } = params as { promptId?: string; stopReason?: string }
      return this.ownEnd(promptId, stopReason)
    }
    const { update: n } = params as { update?: GrokNews }
    if (!n) return
    const helper = [...this.tasks].find(([, t]) => t.subagent !== undefined && t.subagent === n.subagent_id)?.[0]
    switch (n.sessionUpdate) {
      case 'turn_completed':
        return this.ownEnd(n.prompt_id, n.stop_reason)
      case 'subagent_spawned': {
        // the child says it too, a moment later
        const call = [...this.calls.values()].find((c) => HELPERS.has(nameOf(c) ?? '') && !this.tasks.has(c.toolCallId) && c.rawInput?.description === n.description)
        return call && n.subagent_id && !helper ? this.helped(call.toolCallId, n.subagent_id) : undefined
      }
      case 'subagent_finished':
        return helper ? this.over(helper, n.status === 'completed' ? 'completed' : n.status === 'cancelled' ? 'stopped' : 'failed') : undefined
      case 'task_backgrounded':
        return n.tool_call_id ? this.began(n.tool_call_id, { description: n.description || n.command || 'a command', id: n.task_id }) : undefined
      case 'task_completed': {
        const { task_id, exit_code, signal } = n.task_snapshot ?? {}
        const id = [...this.tasks].find(([key, t]) => (t.id ?? key) === task_id)?.[0]
        return id ? this.over(id, signal ? 'stopped' : exit_code ? 'failed' : 'completed') : undefined
      }
      case 'retry_state':
        if (n.type !== 'retrying' || !this.turn || this.turn.retried) return
        this.turn.retried = true
        return this.emit(notice(`Grok couldn’t reach its model and tries again${n.reason ? `: ${n.reason}` : '.'}`, 'warning'))
      case 'auto_compact_started':
        return this.compacting(true)
      case 'auto_compact_completed':
        this.used = n.tokens_after || this.used
        this.compacting(false)
        return this.emit(notice(SUMMARIZED))
    }
  }

  /** A turn that nobody's message began is over. */
  private ownEnd(message: string | undefined, reason: string | undefined): void {
    if (this.dropping && !this.turn && message?.startsWith('remote-turn-')) return this.dropping.done()
    if (this.open || !this.turn || this.reading) return
    if (reason === 'cancelled' && !this.turn.denied) this.turn.stopped = true
    this.turn.last = message ?? null
    this.end()
  }

  private onGoal({ goal, ended, notCreated }: GrokGoal): void {
    if (notCreated) return
    if (goal && goal.status !== 'active') this.emit(notice(`Goal: “${goal.objective}”, ${goal.status}.`))
    else if (!goal && ended) this.emit(notice('It doesn’t work towards a goal any more.'))
  }

  private onText(text: string, thinking: boolean): void {
    this.readUp()
    if (this.part?.thinking !== thinking) {
      this.flush()
      this.part = { id: randomUUID(), thinking, text: '' }
      if (this.turn) this.turn.steps++
    }
    const { part } = this
    if (!part) return
    // empty lines set it apart from what came before, which it is already
    const more = part.text ? text : text.trimStart()
    part.text += more
    if (more && !thinking) this.emit({ kind: 'text_delta', messageId: part.id, text: more })
  }

  /** What it wrote so far is complete. */
  private flush(): void {
    const { part } = this
    this.part = null
    const text = part?.text.trimEnd()
    if (!part || !text) return
    if (this.turn && !part.thinking) Object.assign(this.turn, { said: true, denied: false })
    if (!part.thinking) this.emit({ kind: 'assistant_text', messageId: part.id, text })
    else if (this.summary.showThinking) this.emit({ kind: 'thinking', messageId: part.id, text })
  }

  private onCall(news: AcpCall): void {
    const id = news.toolCallId
    const known = this.calls.get(id)
    const over = news.status === 'completed' || news.status === 'failed'
    if (this.halted.has(id) || (!known && (over || this.turn?.stopped))) return
    if (!known) {
      this.readUp()
      // what a command in the background still says
      if (this.tasks.has(id) || this.has.results.has(id)) return
      this.own()
      this.flush()
    }
    // it says what has changed, and its name only once
    const call = { ...known, ...Object.fromEntries(Object.entries(news).filter(([, v]) => v !== undefined)), toolCallId: id, shown: known?.shown ?? false, denied: known?.denied ?? false }
    if (known && nameOf(known)) call._meta = { 'x.ai/tool': { name: nameOf(known) } }
    this.calls.set(id, call)
    const tool = nameOf(call) ?? call.title ?? 'tool'
    // a plan is asked about, and a list of steps is known once it is written
    if (!call.shown && call.rawInput && !PLANS.has(tool) && (tool !== 'todo_write' || (over && Array.isArray(call.rawInput.todos)))) this.show(call, tool)
    if (!over) return
    this.calls.delete(id)
    if (!call.shown) return
    const result = toResult(call, call.denied)
    this.emit(result)
    if (HELPERS.has(tool) && !goesOn(result.content)) this.over(id, result.isError ? 'failed' : 'completed')
    this.passOn()
  }

  private show(call: AcpCall & { shown: boolean }, tool: string): void {
    call.shown = true
    if (this.turn) this.turn.steps++
    const args = call.rawInput ?? {}
    const { name, input } = QUESTIONS.has(tool) ? { name: 'AskUserQuestion', input: { questions: questionsOf(args.questions) } } : toCard(tool, args, this.summary.cwd)
    this.emit({ kind: 'tool_use', toolUseId: call.toolCallId, name, input })
  }

  // ---- what it asks ----

  private onRequest(method: string, params: unknown, answer: (result: unknown) => void): boolean {
    if (method === 'session/request_permission') this.onPermission(params as AcpPermission, answer)
    else if (method === '_x.ai/ask_user_question') this.onQuestions(params as { toolCallId?: string; questions: GrokQuestion[] }, answer)
    else if (method === '_x.ai/exit_plan_mode') this.onPlan(params as { toolCallId?: string; planContent?: string }, answer)
    else return false
    return true
  }

  private onPermission({ sessionId, toolCall, options, _meta }: AcpPermission, answer: (result: unknown) => void): void {
    const mine = !sessionId || sessionId === this.summary.threadId
    if (mine) this.onCall(toolCall)
    const known = this.calls.get(toolCall.toolCallId)
    const tool = (known && nameOf(known)) ?? nameOf(toolCall) ?? toolCall.title ?? 'tool'
    const args = _meta?.subagentInput ?? known?.rawInput ?? toolCall.rawInput ?? {}
    const { name, input } = toCard(_meta?.subagentInput ? 'spawn_subagent' : tool, args, this.summary.cwd)
    const pick = (kind: string) => {
      const o = options.find((x) => x.kind === kind)
      answer({ outcome: o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' } })
    }
    if (this.deps.host.lookups?.()?.tools.includes(name)) return pick('allow_once')
    const forGood = options.find((o) => o.kind === 'allow_always')
    const rule = name === 'Bash' ? String(input.command) : name.startsWith('mcp__') ? name.slice(5).replace('__', ': ') : null
    const always: AlwaysAllow | undefined = !forGood ? undefined : /\bedits\b/.test(forGood.name) ? this.allEdits(input) : rule ? { rules: [rule], directories: [], edits: false, lasts: 'folder' } : undefined
    this.ask(toolCall.toolCallId, name, input, {
      allow: (body) => pick(body.always && always ? 'allow_always' : 'allow_once'),
      deny: () => {
        if (known) known.denied = true
        if (this.turn && mine) this.turn.denied = true
        pick('reject_once')
      },
      cancel: () => answer({ outcome: { outcome: 'cancelled' } }),
    }, { ...(always ? { always } : {}), ...(mine ? {} : { agentId: sessionId }) })
  }

  /** It asks about none in the folder of the session then; about others it does all the same. */
  private allEdits(input: Record<string, unknown>): AlwaysAllow | undefined {
    const { cwd } = this.summary
    const inside = typeof input.file_path === 'string' && !path.relative(cwd, input.file_path).startsWith('..')
    return inside ? { rules: [], directories: [], edits: true, within: cwd, lasts: 'session' } : undefined
  }

  private onQuestions({ toolCallId = '', questions: asked }: { toolCallId?: string; questions: GrokQuestion[] }, answer: (result: unknown) => void): void {
    const questions = questionsOf(asked)
    if (questions.length === 0) return answer({ outcome: 'cancelled' })
    const cancel = () => answer({ outcome: 'cancelled' })
    this.ask(toolCallId, 'AskUserQuestion', { questions }, {
      allow: (body) => answer({ outcome: 'accepted', answers: answersFor(asked, picks(questions, (body.updatedInput?.answers ?? {}) as Record<string, unknown>)) }),
      deny: cancel,
      cancel,
    })
  }

  private onPlan({ toolCallId = '', planContent = '' }: { toolCallId?: string; planContent?: string }, answer: (result: unknown) => void): void {
    const input = { plan: planOf(planContent) }
    const call = this.calls.get(toolCallId)
    if (call && !call.shown) {
      call.shown = true
      this.emit({ kind: 'tool_use', toolUseId: toolCallId, name: 'ExitPlanMode', input })
    }
    this.ask(toolCallId, 'ExitPlanMode', input, {
      allow: (body) => {
        // it goes on in this one, and says so
        const { auto, never } = partsOf(isGrokMode(body.mode) ? body.mode : 'default')
        if (auto !== this.set.auto || never !== this.set.never) this.client?.notify('_x.ai/yolo_mode_changed', { sessionId: this.summary.threadId, yolo_mode: never, auto_mode: auto })
        this.set = { ...this.set, auto, never }
        answer({ outcome: 'approved' })
      },
      deny: (body) => answer({ outcome: 'cancelled', feedback: body.message || FEEDBACK }),
      cancel: () => answer({ outcome: 'cancelled' }),
    })
  }

  private ask(toolUseId: string, toolName: string, input: Record<string, unknown>, how: Pending, more: Pick<Extract<AgentEvent, { kind: 'permission_request' }>, 'always' | 'onlyThere' | 'agentId'> = {}): void {
    this.own()
    this.flush()
    // a window still asks what it did when SparkMan was away
    const before = toolUseId && this.window ? this.openRequest(toolUseId) : null
    const requestId = before ?? randomUUID()
    this.pending.set(requestId, how)
    if (!before) this.emit({ kind: 'permission_request', requestId, toolUseId: toolUseId || requestId, toolName, input, ...more })
  }

  private openRequest(toolUseId: string): string | null {
    const asked = this.events.findLast(({ event: e }) => e.kind === 'permission_request' && e.toolUseId === toolUseId)?.event
    if (asked?.kind !== 'permission_request') return null
    return this.events.some(({ event: e }) => e.kind === 'permission_resolved' && e.requestId === asked.requestId) ? null : asked.requestId
  }

  private dropAsked(): void {
    for (const [requestId, p] of [...this.pending]) {
      this.pending.delete(requestId)
      this.emit({ kind: 'permission_resolved', requestId, behavior: 'deny' })
      p.cancel()
    }
  }

  // ---- plumbing ----

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private setState(state: SessionState): void {
    if (this.summary.state === state) return
    this.summary.state = state
    this.emit({ kind: 'status', state })
    this.changed()
  }

  private changed(): void {
    if (!this.closing) this.deps.onChange(this.summary)
  }

  private compacting(on: boolean): void {
    if (this.summarizing === on) return
    this.summarizing = on
    this.emit({ kind: 'compacting', on })
  }

  private emit(event: AgentEvent): void {
    if (event.kind === 'tool_use') this.has.calls.add(event.toolUseId)
    else if (event.kind === 'tool_result') this.has.results.add(event.toolUseId)
    const live = isLiveOnly(event)
    const env: EventEnvelope = { seq: live ? this.seq : ++this.seq, ts: this.now(), event }
    if (!live && !this.closing) {
      this.events.push(env)
      this.deps.persist(this.id, env)
      this.summary.updatedAt = env.ts
    }
    for (const fn of this.listeners.keys()) fn(env)
  }
}

interface McpList {
  result: { servers: { name: string; source?: string; session?: { enabled?: boolean; status?: string; error?: string; tools?: { name: string; description?: string }[] } }[] }
}

function toServer({ name, source, session: s }: McpList['result']['servers'][number]): McpServerInfo {
  const tools = (s?.tools ?? []).map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}) }))
  const status = s?.enabled === false ? 'disabled' : s?.status === 'ready' ? 'connected' : s?.status === 'initializing' || !s?.status ? 'pending' : /auth|sign|log ?in/i.test(`${s.status} ${s.error ?? ''}`) ? 'needs-auth' : 'failed'
  return { name, status, ...(s?.error ? { error: s.error } : {}), ...(source ? { scope: source === 'local' ? 'user' : source } : {}), tools }
}
