import { randomUUID } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import {
  isLiveOnly,
  isOmpMode,
  OMP_MODES,
  type AgentEvent,
  type Capabilities,
  type ContextUsage,
  type Effort,
  type EventEnvelope,
  type HostMode,
  type ImageAttachment,
  type McpServerInfo,
  type OmpMode,
  type PermissionDecisionBody,
  type PlanUsage,
  type PluginInfo,
  type RewindResult,
  type SessionState,
  type SessionSummary,
  type TakenBack,
  type UserMessage,
} from '../../src/host-sessions/protocol.ts'
import { asWritten } from '../../src/host-sessions/shell.ts'
import { saveAttachments, withFiles, type SavedFile } from '../host-sessions/files.ts'
import { BusyError, UnsupportedError, type HostSession, type SessionHooks } from '../host-sessions/host-session.ts'
import { toEvents, type OmpEntry } from './entries.ts'
import { LEVELS, toOption, type OmpModel } from './models.ts'
import { SessionTail } from './records.ts'
import { OmpClient, type OmpStart, type OmpTransport } from './rpc.ts'
import { ASK_TOOL, questionsIn, textOf, toCard, todosIn, toResult } from './tools.ts'
import type { HostTool, OmpBlock, OmpCommand, OmpFrame, OmpMessage } from './types.ts'

/** What all omp sessions here share. */
export interface OmpHost {
  version: string
  start: (s: OmpStart) => OmpTransport
  /** what can be used right now, with omp's settings written down for it */
  prepare: () => Promise<OmpModel[]>
  models: () => Promise<OmpModel[]>
  /** the commands omp said it knows when it last started; before that, COMMANDS */
  commands: readonly OmpCommand[]
  /** SparkMan's read-only tools, which it runs itself; null while they are turned off */
  lookups?: () => { tools: HostTool[]; call: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }> } | null
  /** the terminals it can be open in as well; none on a host that has no tmux */
  windows?: {
    has: (id: string) => boolean
    prepare: (id: string, start: OmpStart) => void
    link: (id: string) => OmpTransport
    enter: (id: string) => Promise<void>
    /** which omp has it open there; null once it hasn't any more */
    at?: (id: string, pid: number | null) => void
  }
}

/** What bridge.ts says when SparkMan begins to follow a window. */
interface WindowState {
  instance: string
  /** the last line it has kept */
  n: number
  pid: number
  model: string | null
  thinking: string | null
  sessionFile: string | null
  turnAt: number | null
  idle: boolean
  helpers: OmpFrame[]
  /** more happened meanwhile than it has kept */
  lost: boolean
  /** somebody started this omp themselves, in a terminal */
  own?: boolean
  /** all that was said so far, when that was asked for */
  history?: OmpEntry[]
  commands: OmpCommand[]
}

export interface OmpSessionDeps extends SessionHooks {
  host: OmpHost
  /** offer `never-ask` (opt-in per host, like Claude's bypass mode) */
  allowBypass?: boolean
  /** where pictures go that a tool gives back */
  filesDir: string
  idleMs?: number
}

/** a process takes about 250 MB, and starts again in half a second */
const IDLE_MS = 10 * 60_000
const START_MS = 30_000
/** it is taken at once, but a command such as /compact answers when it is done */
const PROMPT_MS = 30 * 60_000
/** how long a window may take to come up, and an omp that was told to end, to be gone */
const OPEN_MS = 12_000
const GONE_MS = 6000
/** what a window lets the tools do without an OK, by mode */
const RULES: Record<OmpMode, { all: boolean; tools: string[] }> = { ask: { all: false, tools: [] }, edits: { all: false, tools: ['write', 'edit'] }, 'never-ask': { all: true, tools: [] } }
/** omp takes no longer line than 1 MiB */
const MOST_IN_LINE = 900_000
/** what omp's own commands may do here: the others belong to a terminal, change what SparkMan keeps track of, or send a conversation to a website */
export const COMMANDS: readonly OmpCommand[] = [
  { name: 'compact', description: 'Summarize the conversation to make room', input: { hint: '[focus]' } },
  { name: 'context', description: 'Show what takes up the context' },
  { name: 'jobs', description: 'Show what runs in the background', input: { hint: '[full|kill <id>|kill all]' } },
  { name: 'shake', description: 'Drop bulky tool results from the conversation', input: { hint: '[elide|images|thinking]' } },
  { name: 'todo', description: 'Change the to-do list', input: { hint: '<subcommand>' } },
  { name: 'tools', description: 'Show the tools it has' },
].map((c) => ({ ...c, source: 'builtin' }))
const KEPT = new Set(COMMANDS.map((c) => c.name))
/** these need more of a window than there is here */
const WINDOWED = new Set(['annotate', 'autoresearch'])
const offered = (c: OmpCommand) => (c.source === 'builtin' ? KEPT.has(c.name) : !WINDOWED.has(c.name))
const EDITS = new Set(['write', 'edit'])

interface Message {
  uuid: string
  /** as omp gets it */
  text: string
  images: ImageAttachment[]
  said: UserMessage
  /** omp has it, and reads it after the step it is at */
  sent: boolean
}

interface Pending {
  /** what omp is told */
  allow: (body: PermissionDecisionBody) => void
  deny: () => void
  /** omp takes the answer only from its own dialog in the window */
  onlyThere?: boolean
  /** the tool that can be let through from now on */
  tool?: string
  /** omp's name of the question */
  ompId: string
}

interface Turn {
  at: number
  steps: number
  stopped: boolean
  /** the prompt it answers; null when omp began by itself */
  prompt: string | null
  /** what went wrong last, unless something has worked since */
  error: string | null
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '')
/** A conversation is called after what was said first. */
const shortened = (said: string) => {
  const title = asWritten(said)
  return title.length > 60 ? `${title.slice(0, 57)}…` : title
}
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))
/** "404 Model … (type=not_found_error)": the end is of no use to anybody */
const clean = (s: string): string => s.replace(/\s*\(type=[\w-]+\)\s*$/, '')

const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const runs = (pid: number): boolean => {
  try {
    // the simulator’s omp is in this very process
    return pid !== process.pid && process.kill(pid, 0)
  } catch {
    return false
  }
}

/** An omp conversation on the host: a process of its own while it is at work, or the omp in a terminal while it is open there, speaking SparkMan's event protocol. */
export class OmpSession implements HostSession {
  readonly summary: SessionSummary
  private readonly deps: OmpSessionDeps
  private readonly events: EventEnvelope[]
  private seq: number
  private readonly listeners = new Map<(env: EventEnvelope) => void, (() => void) | undefined>()
  private readonly pending = new Map<string, Pending>()
  private waiting: Message[] = []
  /** tools that needn't ask any more, until this session is closed */
  private readonly allowed = new Set<string>()
  private client: OmpClient | null = null
  private starting: Promise<OmpClient> | null = null
  private startedAt: number | null = null
  /** the model the process runs with */
  private model: OmpModel | null = null
  /** another model or effort was picked: the next message starts a new process */
  private stale = false
  private turn: Turn | null = null
  /** the message that is on its way to omp, until it is read */
  private reading: Message | null = null
  private readonly calls = new Map<string, { tool: string; name: string; input: Record<string, unknown> }>()
  private readonly helpers = new Map<string, string>()
  /** nothing it started is left that could wake it: a helper, or a command that went on in the background */
  private settled = true
  /** parts of the message being written that are already in the conversation */
  private readonly told = new Set<string>()
  private tokens: number
  private inContext: { tokens: number; input: number; cached: number; output: number } | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private closing = false
  /** the omp in a terminal that has this session open; `client` talks to that one then */
  private window: { instance: string; pid: number; commands: OmpCommand[] } | null = null
  private joining: Promise<void> | null = null
  /** since when a window is on its way: omp must not have the session open twice */
  private openingAt = 0
  /** why the window said it would end */
  private ending: string | null = null
  /** the omp that had it open in a terminal, which may not be quite gone */
  private left: number | null = null
  private leftAt = 0
  /** the line of the window that is being read */
  private from: string | null = null
  /** omp's own record of the conversation, which has a name for every answer */
  private record: { file: string; tail: SessionTail; answer: string | null } | null = null
  /** the copy a fork was cut from, which nobody needs once it is */
  private scrap: string | null = null

  constructor(summary: SessionSummary, events: EventEnvelope[], deps: OmpSessionDeps) {
    this.summary = summary
    this.events = events
    this.deps = deps
    this.seq = events.at(-1)?.seq ?? 0
    this.tokens = events.reduce((n, { event: e }) => (e.kind === 'turn_end' ? (e.tokens ?? n) : n), 0)
    if (!isOmpMode(summary.mode) || (summary.mode === 'never-ask' && deps.allowBypass !== true)) summary.mode = 'ask'
  }

  get id(): string {
    return this.summary.id
  }

  private get mode(): OmpMode {
    return isOmpMode(this.summary.mode) ? this.summary.mode : 'ask'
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
    return { asks: this.pending.size > 0, since: this.startedAt, tasks: this.helpers.size || (this.settled ? 0 : 1) }
  }

  // ---- what somebody does ----

  send(written: string, images: ImageAttachment[] = [], saved: { pictures: string[]; files: SavedFile[] } = { pictures: [], files: [] }): void {
    const trimmed = written.trim()
    const { pictures, files } = saved
    if (!trimmed && images.length + files.length === 0) throw new Error('Message is empty')
    const title = trimmed || files[0]?.name
    if (this.summary.title === 'New session' && title) this.summary.title = shortened(title)
    const uuid = randomUUID()
    const said: UserMessage = { text: trimmed, uuid, ...(images.length ? { images: images.length } : {}), ...(pictures.length ? { pictures } : {}), ...(files.length ? { files: files.map(({ name, size }) => ({ name, size })) } : {}) }
    let message = withFiles(trimmed, files)
    let shown = images
    // more than fits into a line: omp can open them itself
    if (images.reduce((n, i) => n + i.data.length, 0) > MOST_IN_LINE && pictures.length === images.length) {
      message = `${message}${message ? '\n\n' : ''}Attached pictures, saved on this host (open them with the read tool):\n${pictures.map((p) => `- ${path.join(this.deps.filesDir, p)}`).join('\n')}`
      shown = []
    }
    const m: Message = { uuid, text: message, images: shown, said, sent: false }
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
    const back: UserMessage[] = []
    for (const m of [...this.waiting]) {
      const removed = !m.sent || (await this.client?.request<{ removed?: boolean }>('remove_queued_message', { message: m.text, queue: 'steering' }).catch(() => null))?.removed === true
      if (!removed || !this.waiting.includes(m)) continue
      this.waiting = this.waiting.filter((w) => w !== m)
      this.emit({ kind: 'queued', on: false, text: m.said.text })
      back.push(m.said)
    }
    if (back.length === 0) throw new BusyError('omp has already read it.')
    if (!this.turn && !this.reading && this.waiting.length === 0) this.settle()
    return { text: back.flatMap((m) => m.text || []).join('\n\n'), files: back.flatMap((m) => [...(m.pictures ?? []), ...(m.files ?? []).map((f) => f.name)]) }
  }

  decide(requestId: string, body: PermissionDecisionBody): boolean {
    const p = this.pending.get(requestId)
    if (!p) return false
    if (p.onlyThere) throw new BusyError('omp takes the answer to this one only in its window in tmux.')
    this.pending.delete(requestId)
    const always = body.behavior === 'allow' && body.always === true && p.tool !== undefined
    if (always) this.allowed.add(p.tool!)
    this.emit({ kind: 'permission_resolved', requestId, behavior: body.behavior, ...(always ? { always } : {}) })
    if (body.behavior === 'allow') p.allow(body)
    else p.deny()
    return true
  }

  async setMode(mode: HostMode): Promise<void> {
    if (!isOmpMode(mode)) throw new Error(`Unknown mode: ${mode}`)
    if (mode === 'never-ask' && this.deps.allowBypass !== true) throw new Error('Never ask is disabled on this host')
    this.summary.mode = mode
    delete this.summary.ownRules
    this.emit({ kind: 'mode', mode })
    this.changed()
    if (this.window) await this.rule()
  }

  async setModel(model: string): Promise<void> {
    if (!(await this.deps.host.models()).some((m) => m.ref === model)) throw new BusyError('This model isn’t being served right now.')
    if (this.window) {
      // the list it chooses from is as old as the window
      await this.deps.host.prepare()
      // what it is now, the window says itself
      return void (await this.client!.request('set_model', { model }))
    }
    this.summary.model = model
    this.emit({ kind: 'model', model })
    this.changed()
    this.renew()
  }

  async setEffort(effort: Effort): Promise<void> {
    if (this.window) return void (await this.client!.request('set_thinking', { level: LEVELS.find((l) => l === effort) ?? 'high' }))
    this.summary.options = { ...this.summary.options, effort }
    this.emit({ kind: 'effort', effort })
    this.changed()
    this.renew()
  }

  async setShowThinking(enabled: boolean): Promise<void> {
    this.summary.showThinking = enabled
    this.emit({ kind: 'show_thinking', enabled })
    this.changed()
  }

  async interrupt(): Promise<void> {
    if (this.waiting.length > 0) {
      const n = this.waiting.length
      this.waiting = []
      this.emit({ kind: 'queued', on: false })
      this.emit({ kind: 'notice', level: 'info', source: 'omp', text: `Dropped ${n} waiting message${n === 1 ? '' : 's'}.` })
    }
    this.denyAll()
    if (this.turn) this.turn.stopped = true
    if (!this.client || !this.turn) {
      // it is only starting
      this.reading = null
      return this.end(true)
    }
    const { turn, client } = this
    if (this.window) {
      await client.request('abort').catch(() => null)
      // what it still says about it belongs to this turn
      for (const until = Date.now() + 3000; this.turn === turn && Date.now() < until; ) await nap(20)
      if (this.turn === turn) this.end(true)
      return
    }
    await client.request('abort_and_restore_queue').catch(() => null)
    // its last word comes before the answer to this, unless it had nothing more to say
    if (this.turn === turn) this.end(true)
  }

  async capabilities(): Promise<Capabilities> {
    const models = await this.deps.host.models()
    const commands = this.window ? this.window.commands : this.deps.host.commands.filter(offered)
    return {
      commands: commands.map((c) => ({ name: c.name, description: c.description ?? '', argumentHint: c.input?.hint ?? '', ...(c.aliases ? { aliases: c.aliases } : {}), ...(c.source === 'builtin' ? { builtin: true } : {}) })),
      terminalCommands: [],
      skills: commands.filter((c) => c.source === 'skill').map((c) => c.name),
      models: models.filter((m) => !m.unlisted || m.ref === this.summary.model).map(toOption),
      agents: [],
      account: null,
      outputStyle: null,
    }
  }

  async context(): Promise<ContextUsage> {
    const saved = this.events.findLast((e) => e.event.kind === 'context')?.event
    const now = this.inContext
    const totalTokens = now?.tokens ?? (saved?.kind === 'context' ? (saved.tokens ?? 0) : 0)
    const model = this.model ?? (await this.deps.host.models()).find((m) => m.ref === this.summary.model)
    const maxTokens = model?.context ?? 0
    return {
      model: model?.name ?? this.summary.model ?? 'omp',
      totalTokens,
      maxTokens,
      percentage: maxTokens > 0 ? (totalTokens / maxTokens) * 100 : 0,
      categories: now
        ? [
            { name: 'Cached input', tokens: now.cached, color: 'inactive' },
            { name: 'Input', tokens: now.input, color: 'claude' },
            { name: 'Output', tokens: now.output, color: 'success' },
          ].filter((c) => c.tokens > 0)
        : [],
      memoryFiles: [],
      mcpTools: [],
    }
  }

  async planUsage(): Promise<PlanUsage> {
    return { available: false, subscriptionType: null, windows: [] }
  }

  /** It looks for them when it starts. */
  async reloadSkills(): Promise<string[]> {
    this.renew()
    return (await this.capabilities()).skills
  }

  async setProfile(): Promise<void> {
    throw new UnsupportedError('Choosing a profile')
  }

  async mcpServers(): Promise<McpServerInfo[]> {
    throw new UnsupportedError('The list of MCP servers')
  }

  async mcpAction(): Promise<void> {
    throw new UnsupportedError('Turning MCP servers on and off')
  }

  async stopTask(taskId: string): Promise<void> {
    if (!this.helpers.has(taskId)) throw new BusyError('It isn’t at work any more.')
    if (this.window) throw new BusyError('omp stops this one only in its window in tmux.')
    await this.client!.request('cancel_subagent', { subagentId: taskId })
  }

  async toBackground(): Promise<boolean> {
    throw new UnsupportedError('Running commands in the background')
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
    if (!this.window) this.denyAll()
    this.closing = true
    if (this.window) this.client?.close()
    else this.stop()
    const ended = [...this.listeners.values()]
    this.listeners.clear()
    for (const fn of ended) fn?.()
  }

  // ---- the process ----

  private async begin(m: Message): Promise<void> {
    this.reading = m
    try {
      const client = await this.ready()
      if (this.reading !== m) return // stopped meanwhile
      const no = this.refuse(m)
      if (no) {
        this.reading = null
        this.emit({ kind: 'command_output', text: no })
        return this.next()
      }
      if (m.images.length > 0 && this.model && !this.model.images) throw new Error(`${this.model.name} can’t look at pictures. Pick another model, or send the message without them.`)
      if (this.window) return await this.write(client, m)
      this.turn = { at: this.now(), steps: 0, stopped: false, prompt: m.uuid, error: null }
      const { agentInvoked } = (await client.request<{ agentInvoked?: boolean } | undefined>('prompt', { message: m.text, ...this.pictures(m) }, PROMPT_MS)) ?? {}
      // a command omp did by itself: nobody was asked anything
      if (agentInvoked === false && this.turn?.prompt === m.uuid) {
        this.turn = null
        this.reading = null
        return this.next()
      }
      this.passOn()
    } catch (err) {
      if (this.reading !== m) return
      this.turn ??= { at: this.now(), steps: 0, stopped: false, prompt: null, error: null }
      this.turn.error = reasonOf(err)
      this.end()
    }
  }

  /** Why one of omp's own commands isn't for here. */
  private refuse(m: Message): string | null {
    const word = /^\/([\w:.-]+)(?=\s|$)/.exec(m.text)?.[1]
    const known = word && this.deps.host.commands.find((c) => c.name === word || c.aliases?.includes(word))
    if (this.window && known && known.source === 'builtin' && word !== 'compact') return `/${word} can only be used in the window in tmux.`
    return known && !offered(known) ? `/${word} isn’t available here.` : null
  }

  private pictures(m: Message): { images?: { type: 'image'; data: string; mimeType: string }[] } {
    return m.images.length > 0 ? { images: m.images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mediaType })) } : {}
  }

  /** The process, started when there is none, with the model somebody picked. */
  private ready(): Promise<OmpClient> {
    this.clearIdleTimer()
    if (this.joining) return this.joining.then(() => this.ready())
    if (this.window) return Promise.resolve(this.client!)
    if (this.deps.host.windows?.has(this.id)) return this.follow().then(() => (this.window ? this.client! : this.ready()))
    if (this.now() - this.openingAt < OPEN_MS) return Promise.reject(new BusyError('This session is being opened in tmux. Send it again in a moment.'))
    if (this.starting) return this.starting
    if (this.client && !this.stale) return Promise.resolve(this.client)
    this.stop()
    const starting = this.start().finally(() => {
      if (this.starting === starting) this.starting = null
    })
    this.starting = starting
    return starting
  }

  /** How omp is started for this session, with the model that is wanted. */
  private async plan(): Promise<{ start: OmpStart; model: OmpModel; kept?: string }> {
    const models = await this.deps.host.prepare()
    const { summary } = this
    // a fork begins with a copy of the conversation it comes from
    if (summary.forkAt && !existsSync(summary.threadId ?? '')) throw new Error('omp’s own record of the conversation this comes from is gone, so it can’t be forked.')
    const model = summary.model === null ? models.find((m) => !m.unlisted) : models.find((m) => m.ref === summary.model)
    if (!model) throw new Error(summary.model === null ? 'No model is being served right now that omp could use.' : `${summary.model.replace(/^\w+\//, '')} isn’t being served right now. Pick another model, or start it again.`)
    const kept = summary.threadId
    const resume = kept && existsSync(kept) ? kept : undefined
    const wanted = summary.options.effort
    const effort = model.thinking && wanted ? (LEVELS.find((l) => l === wanted) ?? 'high') : undefined
    return { model, start: { cwd: summary.cwd, model: model.ref, ...(effort ? { effort } : {}), ...(resume ? (summary.forkAt ? { fork: resume } : { resume }) : {}) }, ...(kept ? { kept } : {}) }
  }

  private async start(): Promise<OmpClient> {
    const { host } = this.deps
    const { summary } = this
    const { start, model, kept } = await this.plan()
    const resume = start.resume ?? start.fork
    await this.otherGone()
    const client: OmpClient = new OmpClient(host.start(start), {
      frame: (f) => client === this.client && this.onFrame(f),
      end: (reason) => client === this.client && this.gone(reason),
    })
    this.client = client
    this.model = model
    this.startedAt = this.now()
    try {
      await Promise.race([client.ready, new Promise((_, no) => setTimeout(() => no(new Error('omp didn’t start in time.')), START_MS).unref())])
      await client.request('negotiate_protocol', { protocolVersion: 2 })
      await client.request('set_event_filter', { events: null, messageUpdates: 'delta' })
      await client.request('set_subagent_subscription', { level: 'progress' })
      await client.request('set_host_tools', { tools: [ASK_TOOL, ...(host.lookups?.()?.tools ?? [])] })
      const file = async () => (await client.request<{ sessionFile?: string }>('get_state'))?.sessionFile
      const sessionFile = await file()
      if (summary.forkAt) {
        await client.request('fork', { entryId: summary.forkAt })
        const cut = await file()
        if (!cut || cut === kept) throw new Error('omp couldn’t fork this conversation.')
        if (sessionFile && sessionFile !== cut && sessionFile !== kept) this.scrap = sessionFile
        summary.threadId = cut
        delete summary.forkAt
      } else if (sessionFile) summary.threadId = sessionFile
    } catch (err) {
      if (this.client === client) this.stop()
      throw err
    }
    if (kept && !resume && this.events.some((e) => e.event.kind === 'assistant_text')) this.emit({ kind: 'notice', level: 'warning', source: 'omp', text: 'omp’s own record of this conversation is gone, so it doesn’t remember what was said before.' })
    summary.model ??= model.ref
    this.emit({ kind: 'session', cwd: summary.cwd, model: model.ref, mode: this.mode, version: host.version })
    this.changed()
    return client
  }

  /** Another model, effort or set of skills: the conversation goes on in a new process. */
  private renew(): void {
    if (this.window) return
    this.stale = true
    if (this.summary.state === 'idle' && this.settled) this.stop()
  }

  private stop(): void {
    this.clearIdleTimer()
    const { scrap, client } = this
    this.scrap = null
    // omp may still be reading it until then
    if (scrap && client) void client.over.then(() => [scrap, scrap.replace(/\.jsonl$/, '')].forEach((f) => rmSync(f, { recursive: true, force: true })))
    this.client?.close()
    this.forget()
    this.stale = false
  }

  private forget(): void {
    this.client = null
    this.startedAt = null
    this.calls.clear()
    this.told.clear()
    for (const [taskId, description] of this.helpers) this.emit({ kind: 'task', taskId, status: 'stopped', description })
    this.helpers.clear()
    this.settled = true
  }

  // ---- in a terminal ----

  /** Lets go of the session, so that a terminal can have it, and writes down how. */
  async share(): Promise<string> {
    const { windows } = this.deps.host
    if (!windows) throw new UnsupportedError('Opening a session in tmux')
    if (windows.has(this.id)) return this.id
    if (this.summary.state === 'running' || !this.settled || this.starting) throw new BusyError('omp is at work. Open it in tmux when it is done.')
    // the window opens what is only made by that
    if (this.summary.forkAt) await this.ready()
    const { start, model } = await this.plan()
    this.openingAt = this.now()
    const { client } = this
    this.stop()
    await Promise.race([client?.over, nap(GONE_MS)])
    this.summary.model ??= model.ref
    windows.prepare(this.id, start)
    return this.id
  }

  restarting = false
  get windowed(): boolean {
    return this.window !== null
  }

  get inWindow(): boolean {
    return this.window !== null
  }

  /** The model it had where it comes from, when that one is served here as well. */
  prefer(model: string): void {
    void this.deps.host.models().then((all) => {
      if (this.summary.model !== null && all.some((m) => m.ref === this.summary.model)) return
      this.summary.model = all.some((m) => m.ref === model) ? model : null
      this.changed()
    }, () => undefined)
  }

  /** The session is open in a terminal: SparkMan takes part there, from where it was. */
  follow(): Promise<void> {
    if (this.window || this.closing) return Promise.resolve()
    this.joining ??= this.join().finally(() => (this.joining = null))
    return this.joining
  }

  private async join(): Promise<void> {
    const { windows } = this.deps.host
    if (!windows?.has(this.id) || (this.client && this.turn)) return
    if (this.client) this.stop()
    let held: OmpFrame[] | null = []
    const client: OmpClient = new OmpClient(windows.link(this.id), {
      frame: (f) => (held ? held.push(f) : client === this.client && this.onFrame(f)),
      end: () => client === this.client && this.parted(),
    })
    const at = this.events.findLast((e) => e.from)?.from?.split(':')
    let state: WindowState
    try {
      await Promise.race([client.ready, nap(START_MS).then(() => Promise.reject(new Error('omp in the terminal doesn’t answer.')))])
      state = await client.request<WindowState>('follow', at ? { instance: at[0], after: Number(at[1]) } : this.events.length === 0 ? { history: true } : {})
    } catch (err) {
      client.close()
      if (windows.has(this.id)) throw err
      // it was ended by force
      if (this.turn || this.pending.size > 0) this.parted()
      return
    }
    if (this.closing) return client.close()
    const same = at?.[0] === state.instance || state.history !== undefined
    this.client = client
    this.window = { instance: state.instance, pid: state.pid, commands: [...COMMANDS.filter((c) => c.name === 'compact'), ...state.commands.filter((c) => !WINDOWED.has(c.name))] }
    this.openingAt = 0
    this.ending = null
    windows.at?.(this.id, state.pid)
    if (state.history) {
      this.from = `${state.instance}:${state.n}`
      this.backfill(toEvents(state.history, this.summary.cwd, state.idle))
      this.from = null
    }
    this.recall(same, state)
    this.adopt(state)
    if (state.lost) this.emit({ kind: 'notice', level: 'warning', source: 'omp', text: 'More was said in the terminal than SparkMan could get back. The part before this is only there.' })
    const missed = held
    held = null
    for (const f of missed) this.onFrame(f)
    // one that somebody started themselves keeps to its own rules until a mode is picked here
    if (state.own && !this.events.some((e) => e.event.kind === 'mode')) this.summary.ownRules = true
    else await this.rule()
    this.emit({ kind: 'commands_changed' })
    this.changed()
  }

  /** What was said before SparkMan knew of it. */
  private backfill(said: EventEnvelope[]): void {
    for (const { event, ts } of said) {
      if (event.kind === 'user' && this.summary.title === 'New session' && event.text.trim()) this.summary.title = shortened(asWritten(event.text.trim()).split('\n')[0])
      this.emit(event, ts)
      if (event.kind === 'context') this.inContext = { tokens: event.tokens ?? 0, input: 0, cached: 0, output: 0 }
      if (event.kind === 'turn_end') this.tokens = event.tokens ?? this.tokens
    }
  }

  /** Somebody goes on with it in a terminal that SparkMan takes no part in: what is said there is added when it comes back. */
  leave(): void {
    if (this.window || this.joining || !this.summary.threadId || this.summary.transcriptSeq !== undefined) return
    this.summary.transcriptSeq = new SessionTail(this.summary.threadId).next().entries.length
    if (this.turn) this.end(true)
    if (this.client) this.stop()
    this.changed()
  }

  comeBack(): void {
    const { transcriptSeq, threadId, cwd } = this.summary
    if (transcriptSeq === undefined || !threadId) return
    delete this.summary.transcriptSeq
    const { entries } = new SessionTail(threadId).next()
    const all = toEvents(entries, cwd, true)
    const names = (some: EventEnvelope[]) => new Set<string | undefined>(some.flatMap(({ event: e }) => (e.kind === 'user' ? [e.uuid] : e.kind === 'checkpoint' ? [e.assistantUuid] : [])))
    const lastOf = (known: Set<string | undefined>) => all.findLastIndex((e) => [...names([e])].some((n) => n && known.has(n)))
    // by what is here; a session from before omp's answers had names here goes by how much omp had written
    const here = lastOf(names(this.events))
    const rest = all.slice((here >= 0 ? here : lastOf(names(toEvents(entries.slice(0, transcriptSeq), cwd, true)))) + 1)
    // the end of a turn that was here already
    this.backfill(rest[0]?.event.kind === 'turn_end' ? rest.slice(1) : rest)
    this.changed()
  }

  /** What this object knew before SparkMan was away: what is open is in the conversation, or omp says it again. */
  private recall(same: boolean, state: WindowState): void {
    const recent = this.events.slice(-400)
    this.told.clear()
    for (const { event: e } of recent) if (e.kind === 'assistant_text' || e.kind === 'thinking') this.told.add(e.messageId)
    const over = new Set(this.events.flatMap(({ event: e }) => (e.kind === 'permission_resolved' ? [e.requestId] : e.kind === 'tool_result' ? [e.toolUseId] : [])))
    this.pending.clear()
    for (const { event: e } of recent) {
      if (e.kind === 'tool_use' && same && !over.has(e.toolUseId)) this.calls.set(e.toolUseId, { tool: e.name === 'TodoWrite' ? 'todo' : e.name.toLowerCase(), name: e.name, input: e.input as Record<string, unknown> })
      if (e.kind !== 'permission_request' || over.has(e.requestId)) continue
      if (same) this.pending.set(e.requestId, { ompId: e.requestId, allow: () => undefined, deny: () => undefined })
      else this.emit({ kind: 'permission_resolved', requestId: e.requestId, behavior: 'deny' })
    }
    const last = this.events.findLastIndex((e) => e.event.kind === 'turn_end')
    const began = this.events.find((e, i) => i > last && (e.from || state.history) && (e.event.kind === 'user' || e.event.kind === 'assistant_text' || e.event.kind === 'tool_use'))
    if (!this.turn && ((same && began) || (state.lost && !state.idle))) this.turn = { at: began?.ts ?? state.turnAt ?? this.now(), steps: 0, stopped: false, prompt: null, error: null }
    if (this.turn) this.setState('running')
    this.settled = state.idle && state.helpers.length === 0
  }

  /** The model and how hard it thinks, as they are in the terminal. */
  private adopt(now: { model?: unknown; thinking?: unknown; sessionFile?: unknown }): void {
    const { summary } = this
    if (text(now.sessionFile)) summary.threadId = text(now.sessionFile)
    const model = text(now.model)
    if (model && model !== summary.model) {
      summary.model = model
      this.emit({ kind: 'model', model })
    }
    void this.deps.host.models().then((all) => (this.model = all.find((m) => m.ref === summary.model) ?? null))
    const effort = LEVELS.find((l) => l === now.thinking)
    if (effort && effort !== summary.options.effort) {
      summary.options = { ...summary.options, effort }
      this.emit({ kind: 'effort', effort })
    }
    this.changed()
  }

  /** Tells the window what may go through without an OK: it has to know that while SparkMan is away, too. */
  private async rule(): Promise<void> {
    const { label } = OMP_MODES.find((m) => m.value === this.mode)!
    await this.client?.request('set_rule', { ...RULES[this.mode], label })
  }

  /** A message for omp in the terminal, which begins with it or, when it is at work there, reads it after its next step. */
  private async write(client: OmpClient, m: Message): Promise<void> {
    const [, word, rest] = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(m.text) ?? []
    if (word === 'compact') {
      const before = this.seq
      await client.request('compact', { message: rest ?? '' }, PROMPT_MS)
      if (this.reading !== m) return
      // omp says that only in its window
      if (this.seq === before) this.emit({ kind: 'command_output', text: 'There is nothing to summarize yet.' })
      this.reading = null
      return this.next()
    }
    this.turn ??= { at: this.now(), steps: 0, stopped: false, prompt: null, error: null }
    if (word && this.window?.commands.some((c) => c.name === word)) {
      await client.request('draft', { message: m.text, uuid: m.uuid })
      await this.deps.host.windows!.enter(this.id)
    } else await client.request('prompt', { message: m.text, uuid: m.uuid, ...this.pictures(m) })
  }

  /** The line to the window is gone. */
  private parted(): void {
    const { window, ending } = this
    // omp is still there: it is found again in a moment
    if (window && !ending && this.deps.host.windows?.has(this.id)) {
      this.client = null
      this.window = null
      return
    }
    this.left = window && ending !== 'switched' ? window.pid : null
    this.leftAt = Date.now()
    this.deps.host.windows?.at?.(this.id, null)
    this.window = null
    this.ending = null
    delete this.summary.ownRules
    this.forget()
    this.denyAll()
    this.emit({ kind: 'notice', level: 'info', source: 'omp', text: ending === 'switched' ? 'The terminal went on with another conversation. This one goes on here.' : this.restarting ? 'omp starts anew in its window.' : 'omp was closed in the terminal. This session goes on here.' })
    this.emit({ kind: 'commands_changed' })
    // for somebody who opens it there again from the shell's history
    void this.plan().then(({ start }) => this.deps.host.windows?.prepare(this.id, start)).catch(() => undefined)
    for (const w of this.waiting) w.sent = false
    if (this.turn) this.end(true)
    else this.next()
  }

  /** The omp whose window was closed a moment ago, and that is on its way out. */
  get leaving(): number | null {
    return Date.now() - this.leftAt < GONE_MS ? this.left : null
  }

  /** Two at once would split the conversation: waits until the omp that had it open in a terminal has ended. */
  private async otherGone(): Promise<void> {
    const pid = this.left
    for (const until = Date.now() + GONE_MS; pid !== null && runs(pid) && Date.now() < until; ) await nap(50)
    if (this.left === pid) this.left = null
  }

  /** Something was said in the terminal, or what was written here has arrived there. */
  private heard(f: OmpFrame, m: OmpMessage): void {
    const uuid = text(f.uuid) || text(f.messageId)
    const its = this.waiting.find((w) => w.uuid === uuid)
    if (its) return this.arrived(its)
    if (this.reading?.uuid === uuid) this.reading = null
    if (this.events.some(({ event: e }) => e.kind === 'user' && e.uuid === uuid) || (m.attribution ?? 'user') !== 'user') return
    const written = textOf(m.content)
    const pictures = this.keep(m.content)
    if (this.summary.title === 'New session' && written.trim()) this.summary.title = shortened(written.trim())
    this.emit({ kind: 'user', text: written, uuid, ...(pictures.length ? { images: pictures.length, pictures } : {}) })
  }

  /** It ended without having been told to. */
  private gone(reason: string): void {
    this.forget()
    this.denyAll()
    if (!this.turn) return
    this.turn.error = `omp stopped: ${reason}`
    for (const w of this.waiting) w.sent = false
    this.end()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  // ---- turns ----

  /** Gives omp what was written while it is at work; it reads it after the step it is at. */
  private passOn(now = !this.window): void {
    const { client, turn } = this
    // a window doesn't give back what it has: it gets it when omp is about to read it
    if (!client || !turn || turn.stopped || !now) return
    for (const m of this.waiting) {
      if (m.sent || (m.images.length > 0 && !this.model?.images)) continue
      m.sent = true
      client.request('steer', { message: m.text, uuid: m.uuid, ...this.pictures(m) }).catch(() => {
        m.sent = false
      })
    }
  }

  /** omp got to a message that waited. */
  private arrived(m: Message): void {
    this.waiting = this.waiting.filter((w) => w !== m)
    this.emit({ kind: 'queued', on: false, text: m.said.text })
    this.emit({ kind: 'user', ...m.said })
  }

  /** What omp calls its last answer, if there is a new one: a fork begins there. `leaf`: as the window says. */
  private answer(leaf?: string): string | null {
    const { threadId: file } = this.summary
    if (!file) return null
    const known = this.events.findLast((e) => e.event.kind === 'checkpoint')?.event
    let now = leaf
    if (!now) {
      if (this.record?.file !== file) this.record = { file, tail: new SessionTail(file), answer: null }
      for (const e of this.record.tail.next().entries) if (e.type === 'message' && e.message?.role === 'assistant' && e.id) this.record.answer = e.id
      now = this.record.answer ?? undefined
    }
    return now && !(known?.kind === 'checkpoint' && known.assistantUuid === now) ? now : null
  }

  private end(stopped = false, leaf?: string): void {
    const { turn } = this
    this.reading = null
    if (!turn) return this.next()
    this.turn = null
    if (turn.error && !turn.stopped && !stopped) this.emit({ kind: 'error', message: turn.error })
    if (this.inContext) this.emit({ kind: 'context', tokens: this.inContext.tokens })
    const answer = this.answer(leaf)
    if (answer) this.emit({ kind: 'checkpoint', assistantUuid: answer })
    this.emit({
      kind: 'turn_end', costUsd: 0, durationMs: this.now() - turn.at, isError: turn.error !== null && !turn.stopped && !stopped, numTurns: turn.steps, tokens: this.tokens,
      ...(turn.stopped || stopped ? { stopped: true } : {}),
    })
    this.next()
  }

  /** What to do after a turn: the next message, unless omp has it already and begins by itself. */
  private next(): void {
    if (this.closing) return
    const m = this.waiting.find((w) => !w.sent)
    if (m) {
      this.arrived(m)
      void this.begin(m)
    } else if (this.waiting.length === 0) this.settle()
  }

  private settle(): void {
    this.setState('idle')
    if (this.stale && this.settled) this.stop()
    this.clearIdleTimer()
    if (!this.client || this.window) return
    const timer = setTimeout(() => {
      if (this.idleTimer !== timer || this.summary.state !== 'idle') return
      if (!this.settled) return this.settle()
      this.stop()
    }, this.deps.idleMs ?? IDLE_MS)
    timer.unref()
    this.idleTimer = timer
  }

  // ---- what omp says ----

  private onFrame(f: OmpFrame): void {
    this.from = this.window && typeof f.n === 'number' ? `${this.window.instance}:${f.n}` : null
    try {
      this.read(f)
    } finally {
      this.from = null
    }
  }

  private read(f: OmpFrame): void {
    switch (f.type) {
      case 'window_settings':
        return this.adopt({ model: f.model, thinking: f.thinking, sessionFile: f.sessionFile })
      case 'window_end':
        this.ending = text(f.reason)
        return
      case 'refused': {
        const waits = this.waiting.find((w) => w.uuid === f.uuid)
        if (waits) waits.sent = false
        else if (this.reading?.uuid === f.uuid) {
          this.turn ??= { at: this.now(), steps: 0, stopped: false, prompt: null, error: null }
          this.turn.error = text(f.error)
          this.end()
        }
        return
      }
      case 'agent_start':
        // by itself: a helper is done, or a message came just after the end of a turn
        this.clearIdleTimer()
        this.settled = false
        this.turn ??= { at: typeof f.at === 'number' ? f.at : this.now(), steps: 0, stopped: false, prompt: null, error: null }
        this.setState('running')
        this.passOn()
        return
      case 'agent_end':
        if (f.isTerminal !== false && this.turn?.prompt === null) this.end(false, text(f.leaf) || undefined)
        return
      case 'prompt_result': {
        if (!this.turn) return
        const error = f.error as { message?: string } | undefined
        if (f.status === 'error') this.turn.error = clean(error?.message ?? this.turn.error ?? 'It stopped with an error.')
        else if (f.status === 'completed') this.turn.error = null
        return this.end(f.status === 'aborted')
      }
      case 'session_settled':
        this.settled = true
        for (const m of this.waiting.filter((w) => w.sent)) this.arrived(m)
        if (this.turn?.prompt === null) this.end()
        else if (!this.turn && !this.reading) this.next()
        return
      case 'message_update':
        return this.onUpdate(text(f.messageId), (f.assistantMessageEvent ?? {}) as Record<string, unknown>)
      case 'message_end':
        return this.onMessage(f, f.message as OmpMessage)
      case 'tool_execution_start':
        return this.onTool(text(f.toolCallId), text(f.toolName), (f.args ?? {}) as Record<string, unknown>)
      case 'tool_execution_end':
        return this.onResult(text(f.toolCallId), (f.result ?? {}) as { content?: OmpBlock[]; details?: unknown }, f.isError === true)
      case 'extension_ui_request':
        return this.onRequest(f)
      case 'host_tool_call':
        return this.onQuestions(f)
      case 'host_tool_cancel':
        return this.withdrawn(f)
      case 'available_commands_update':
        this.deps.host.commands = f.commands as OmpCommand[]
        this.emit({ kind: 'commands_changed' })
        return
      case 'command_output':
        return this.emit({ kind: 'command_output', text: text(f.text) })
      case 'auto_retry_start':
        return this.emit({ kind: 'notice', level: 'warning', source: 'api', text: `${clean(text(f.errorMessage)).replace(/\.$/, '')}: retrying (attempt ${String(f.attempt)} of ${String(f.maxAttempts)})` })
      case 'auto_compaction_start':
      case 'manual_compaction_start':
        return this.emit({ kind: 'compacting', on: true })
      case 'auto_compaction_end':
      case 'manual_compaction_end':
        this.emit({ kind: 'compacting', on: false })
        if (f.errorMessage) this.emit({ kind: 'notice', level: 'info', source: 'omp', text: text(f.errorMessage) })
        else if (f.aborted !== true && f.skipped !== true) this.emit({ kind: 'notice', level: 'info', source: 'omp', text: 'The conversation was summarized to make room.' })
        return
      case 'notice':
        return this.emit({ kind: 'notice', level: f.level === 'error' || f.level === 'warning' ? f.level : 'info', source: 'omp', text: text(f.message) })
      case 'subagent_lifecycle':
        return this.onHelper((f.payload ?? {}) as Record<string, unknown>)
    }
  }

  private onUpdate(messageId: string, e: Record<string, unknown>): void {
    const id = `${messageId}-${String(e.contentIndex)}`
    if (e.type === 'text_delta') this.emit({ kind: 'text_delta', messageId: id, text: text(e.delta) })
    else if (e.type === 'text_end') this.tell(id, { type: 'text', text: text(e.content) })
    else if (e.type === 'thinking_end') this.tell(id, { type: 'thinking', thinking: text(e.content) })
  }

  /** Something it wrote, once. */
  private tell(id: string, b: OmpBlock): void {
    if (this.told.has(id)) return
    if (b.type === 'text' && b.text.trim()) this.emit({ kind: 'assistant_text', messageId: id, text: b.text })
    else if (b.type === 'thinking' && b.thinking.trim() && this.summary.showThinking) this.emit({ kind: 'thinking', messageId: id, text: b.thinking })
    else return
    this.told.add(id)
  }

  private onMessage(f: OmpFrame, m: OmpMessage): void {
    const messageId = text(f.messageId)
    if (m.role === 'user') {
      if (this.window) return this.heard(f, m)
      const said = textOf(m.content)
      const its = this.waiting.find((w) => w.sent && w.text === said)
      if (its) this.arrived(its)
      else if (this.reading) this.reading = null
      return
    }
    if (m.role !== 'assistant') return
    if (Array.isArray(m.content)) m.content.forEach((b, i) => this.tell(`${messageId}-${i}`, b))
    this.told.clear()
    if (this.turn) {
      this.turn.steps++
      // Esc in the terminal
      if (this.window && m.stopReason === 'aborted') this.turn.stopped = true
      this.turn.error = m.stopReason === 'error' ? clean(m.errorMessage ?? 'It stopped with an error.') : null
    }
    const { usage: u } = m
    if (!u || u.totalTokens <= 0) return
    this.tokens += u.totalTokens
    this.inContext = { tokens: u.totalTokens, input: u.input + u.cacheWrite, cached: u.cacheRead, output: u.output }
  }

  private onTool(id: string, tool: string, args: Record<string, unknown>): void {
    if (this.window && this.calls.has(id)) return
    // it asks: the card with the question says so
    if (tool === ASK_TOOL.name) return
    const { name, input } = toCard(tool, args, this.summary.cwd)
    this.calls.set(id, { tool, name, input })
    this.emit({ kind: 'tool_use', toolUseId: id, name, input })
  }

  private onResult(id: string, result: { content?: OmpBlock[]; details?: unknown }, isError: boolean): void {
    const call = this.calls.get(id)
    if (!call) return
    this.calls.delete(id)
    // only now it says what the list looks like
    const todos = call.tool === 'todo' && !isError ? todosIn(result.details) : null
    if (todos) this.emit({ kind: 'tool_use', toolUseId: id, name: call.name, input: todos })
    this.emit(toResult(id, result.content, isError, this.keep(result.content)))
    if (this.window) this.passOn(true)
  }

  /** The pictures in what omp says, saved for the page. */
  private keep(content: OmpMessage['content'] | undefined): string[] {
    const images = (Array.isArray(content) ? content : []).flatMap((b): ImageAttachment[] => (b.type === 'image' && /^image\/(?:png|jpeg|gif|webp)$/.test(b.mimeType) ? [{ mediaType: b.mimeType as ImageAttachment['mediaType'], data: b.data }] : []))
    return saveAttachments(this.deps.filesDir, images, []).pictures
  }

  private onHelper(p: Record<string, unknown>): void {
    const taskId = text(p.id)
    const description = this.helpers.get(taskId) ?? (text(p.id) || 'A helper')
    const status = p.status === 'started' ? 'running' : p.status === 'completed' ? 'completed' : p.status === 'failed' ? 'failed' : 'stopped'
    if (status === 'running') this.helpers.set(taskId, description)
    else this.helpers.delete(taskId)
    this.emit({ kind: 'task', taskId, status, description, ...(text(p.description) ? { summary: text(p.description) } : {}), ...(text(p.parentToolCallId) ? { toolUseId: text(p.parentToolCallId) } : {}) })
  }

  // ---- what omp asks ----

  private onRequest(f: OmpFrame): void {
    const id = text(f.id)
    const client = this.client!
    const answer = (a: Record<string, unknown>) => client.answer({ type: 'extension_ui_response', id, ...a })
    const cancel = () => answer({ cancelled: true })
    if (f.approval === true) return this.onApproval(f, answer, cancel)
    switch (f.method) {
      case 'cancel':
        return this.withdrawn(f)
      case 'select':
      case 'confirm':
      case 'input':
      case 'editor': {
        const question = [f.title, f.message].map(text).filter(Boolean).join('\n') || 'omp has a question'
        const yes = f.method === 'confirm'
        const options = (yes ? ['Yes', 'No'] : Array.isArray(f.options) ? f.options : []).map((o) => ({ label: String(o) }))
        const value = (body: PermissionDecisionBody) => text((body.updatedInput?.answers as Record<string, unknown> | undefined)?.[question])
        return this.ask(id, id, { questions: [{ question, multiSelect: false, options }] }, (body) => (yes ? answer({ confirmed: value(body) === 'Yes' }) : answer({ value: value(body) })), cancel)
      }
      case 'notify':
        return this.emit({ kind: 'notice', level: f.notifyType === 'error' || f.notifyType === 'warning' ? f.notifyType : 'info', source: 'omp', text: text(f.message) })
      case 'open_url':
        return this.emit({ kind: 'notice', level: 'info', source: 'omp', text: `omp wants you to open ${text(f.url)}` })
      case 'form':
      case 'ask':
        this.emit({ kind: 'notice', level: 'warning', source: 'omp', text: 'omp showed a form, which SparkMan can’t do yet: it goes on without an answer.' })
        return cancel()
      // the rest is for the edges of a terminal
    }
  }

  private onApproval(f: OmpFrame, answer: (a: Record<string, unknown>) => void, cancel: () => void): void {
    const [head, ...rest] = text(f.title).split('\n')
    const tool = head.replace(/^Allow tool:\s*/, '')
    const options = (Array.isArray(f.options) ? f.options : []).map(String)
    // omp doesn't offer that for a protected folder or a command that can do serious damage: those are always asked
    const routine = options.some((o) => /for this session/i.test(o))
    const approve = () => answer({ value: options.find((o) => o === 'Approve') ?? options[0] })
    if (routine && (this.mode === 'never-ask' || this.allowed.has(tool) || (this.mode === 'edits' && EDITS.has(tool)))) return approve()
    const call = this.calls.get(text(f.toolCallId))
    const reason = rest.find((l) => l.startsWith('Reason: '))?.slice(8)
    // one of a helper: all that is known of it is what omp says here
    const { name, input } = call ?? { name: toCard(tool, {}, '').name, input: { command: rest.join('\n') } }
    const onlyThere = f.answerable === false
    const requestId = this.window ? text(f.id) : randomUUID()
    const known = this.pending.has(requestId)
    // the terminal lets it through from then on as well
    const allow = (body: PermissionDecisionBody) => (this.window && body.always ? answer({ value: options.find((o) => /for this session/i.test(o)) }) : approve())
    this.pending.set(requestId, { ompId: text(f.id), allow, ...(onlyThere ? { onlyThere } : {}), deny: () => (options.includes('Deny') ? answer({ value: 'Deny' }) : cancel()), ...(routine ? { tool } : {}) })
    if (known) return
    this.emit({
      kind: 'permission_request', requestId, toolUseId: text(f.toolCallId) || requestId, toolName: name, input, ...(reason ? { reason } : {}), ...(onlyThere ? { onlyThere } : {}),
      ...(routine ? { always: { rules: [toCard(tool, {}, '').name], directories: [], edits: false, lasts: 'session' as const } } : {}),
    })
  }

  /** Its questions, as the tool it was given for that brings them. */
  private onQuestions(f: OmpFrame): void {
    const id = text(f.id)
    const client = this.client!
    const say = (said: string, isError = false) => client.answer({ type: 'host_tool_result', id, result: { content: [{ type: 'text', text: said }] }, ...(isError ? { isError } : {}) })
    const lookups = this.deps.host.lookups?.()
    if (lookups?.tools.some((t) => t.name === f.toolName)) {
      const failed = (err: unknown) => ({ text: reasonOf(err), isError: true })
      return void lookups.call(text(f.toolName), (f.arguments ?? {}) as Record<string, unknown>).catch(failed).then((r) => say(r.text, r.isError))
    }
    if (f.toolName !== ASK_TOOL.name) return say(`There is no tool ${text(f.toolName)}.`, true)
    const questions = questionsIn((f.arguments ?? {}) as Record<string, unknown>)
    if (questions.length === 0) return say('No question was in it. Give a list `questions`, each with a `question` and its `options`.', true)
    this.ask(id, text(f.toolCallId), { questions }, (body) => {
      const answers = (body.updatedInput?.answers ?? {}) as Record<string, unknown>
      say(questions.map((q) => `${q.question}\n${text(answers[q.question]) || '(no answer)'}`).join('\n\n'))
    }, () => say('The user skipped the question. Use your best judgment.'))
  }

  private ask(ompId: string, toolUseId: string, input: { questions: unknown[] }, allow: Pending['allow'], deny: Pending['deny']): void {
    const requestId = this.window ? ompId : randomUUID()
    const known = this.pending.has(requestId)
    this.pending.set(requestId, { ompId, allow, deny })
    if (known) return
    this.emit({ kind: 'permission_request', requestId, toolUseId: toolUseId || requestId, toolName: 'AskUserQuestion', input })
  }

  /** omp doesn't wait for an answer any more. */
  private withdrawn(f: OmpFrame): void {
    for (const [requestId, p] of this.pending) {
      if (p.ompId !== f.targetId) continue
      this.pending.delete(requestId)
      this.emit({ kind: 'permission_resolved', requestId, behavior: f.approved === true ? 'allow' : 'deny', ...(f.by === 'local' ? { elsewhere: true } : {}) })
    }
  }

  private denyAll(): void {
    for (const [requestId, p] of [...this.pending]) {
      this.pending.delete(requestId)
      this.emit({ kind: 'permission_resolved', requestId, behavior: 'deny' })
      p.deny()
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

  private emit(event: AgentEvent, ts = this.now()): void {
    const live = isLiveOnly(event)
    const env: EventEnvelope = { seq: live ? this.seq : ++this.seq, ts, event, ...(this.from ? { from: this.from } : {}) }
    if (!live && !this.closing) {
      this.events.push(env)
      this.deps.persist(this.id, env)
      this.summary.updatedAt = env.ts
    }
    for (const fn of this.listeners.keys()) fn(env)
  }
}
