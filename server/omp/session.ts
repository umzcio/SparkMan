import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import {
  isLiveOnly,
  isOmpMode,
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
import { saveAttachments, withFiles, type SavedFile } from '../host-sessions/files.ts'
import { BusyError, UnsupportedError, type HostSession, type SessionHooks } from '../host-sessions/host-session.ts'
import { LEVELS, toOption, type OmpModel } from './models.ts'
import { OmpClient, type OmpStart, type OmpTransport } from './rpc.ts'
import { ASK_TOOL, questionsIn, textOf, toCard, todosIn, toResult } from './tools.ts'
import type { OmpBlock, OmpCommand, OmpFrame, OmpMessage } from './types.ts'

/** What all omp sessions here share. */
export interface OmpHost {
  version: string
  start: (s: OmpStart) => OmpTransport
  /** what can be used right now, with omp's settings written down for it */
  prepare: () => Promise<OmpModel[]>
  models: () => Promise<OmpModel[]>
  /** the commands omp said it knows when it last started; before that, COMMANDS */
  commands: readonly OmpCommand[]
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
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))
/** "404 Model … (type=not_found_error)": the end is of no use to anybody */
const clean = (s: string): string => s.replace(/\s*\(type=[\w-]+\)\s*$/, '')

/** An omp conversation on the host: a process of its own while it is at work, speaking SparkMan's event protocol. */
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
    if (this.summary.title === 'New session' && title) this.summary.title = title.length > 60 ? `${title.slice(0, 57)}…` : title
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
    this.emit({ kind: 'mode', mode })
    this.changed()
  }

  async setModel(model: string): Promise<void> {
    if (!(await this.deps.host.models()).some((m) => m.ref === model)) throw new BusyError('This model isn’t being served right now.')
    this.summary.model = model
    this.emit({ kind: 'model', model })
    this.changed()
    this.renew()
  }

  async setEffort(effort: Effort): Promise<void> {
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
    await client.request('abort_and_restore_queue').catch(() => null)
    // its last word comes before the answer to this, unless it had nothing more to say
    if (this.turn === turn) this.end(true)
  }

  async capabilities(): Promise<Capabilities> {
    const models = await this.deps.host.models()
    const commands = this.deps.host.commands.filter(offered)
    return {
      commands: commands.map((c) => ({ name: c.name, description: c.description ?? '', argumentHint: c.input?.hint ?? '', ...(c.aliases ? { aliases: c.aliases } : {}), ...(c.source === 'builtin' ? { builtin: true } : {}) })),
      terminalCommands: [],
      skills: commands.filter((c) => c.source === 'skill').map((c) => c.name),
      models: models.map(toOption),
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

  async stopTask(): Promise<void> {
    throw new UnsupportedError('Stopping background tasks')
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
    this.denyAll()
    this.closing = true
    this.stop()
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
    return known && !offered(known) ? `/${word} isn’t available here.` : null
  }

  private pictures(m: Message): { images?: { type: 'image'; data: string; mimeType: string }[] } {
    return m.images.length > 0 ? { images: m.images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mediaType })) } : {}
  }

  /** The process, started when there is none, with the model somebody picked. */
  private ready(): Promise<OmpClient> {
    this.clearIdleTimer()
    if (this.starting) return this.starting
    if (this.client && !this.stale) return Promise.resolve(this.client)
    this.stop()
    const starting = this.start().finally(() => {
      if (this.starting === starting) this.starting = null
    })
    this.starting = starting
    return starting
  }

  private async start(): Promise<OmpClient> {
    const { host } = this.deps
    const models = await host.prepare()
    const { summary } = this
    const model = summary.model === null ? models[0] : models.find((m) => m.ref === summary.model)
    if (!model) throw new Error(summary.model === null ? 'No model is being served right now that omp could use.' : `${summary.model.replace(/^\w+\//, '')} isn’t being served right now. Pick another model, or start it again.`)
    const kept = summary.threadId
    const resume = kept && existsSync(kept) ? kept : undefined
    const wanted = summary.options.effort
    const effort = model.thinking && wanted ? (LEVELS.find((l) => l === wanted) ?? 'high') : undefined
    const client: OmpClient = new OmpClient(host.start({ cwd: summary.cwd, model: model.ref, ...(effort ? { effort } : {}), ...(resume ? { resume } : {}) }), {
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
      await client.request('set_host_tools', { tools: [ASK_TOOL] })
      const { sessionFile } = (await client.request<{ sessionFile?: string }>('get_state')) ?? {}
      if (sessionFile) summary.threadId = sessionFile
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
    this.stale = true
    if (this.summary.state === 'idle' && this.settled) this.stop()
  }

  private stop(): void {
    this.clearIdleTimer()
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
  private passOn(): void {
    const { client, turn } = this
    if (!client || !turn || turn.stopped) return
    for (const m of this.waiting) {
      if (m.sent || (m.images.length > 0 && !this.model?.images)) continue
      m.sent = true
      client.request('steer', { message: m.text, ...this.pictures(m) }).catch(() => {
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

  private end(stopped = false): void {
    const { turn } = this
    this.reading = null
    if (!turn) return this.next()
    this.turn = null
    if (turn.error && !turn.stopped && !stopped) this.emit({ kind: 'error', message: turn.error })
    if (this.inContext) this.emit({ kind: 'context', tokens: this.inContext.tokens })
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
    if (!this.client) return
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
    switch (f.type) {
      case 'agent_start':
        // by itself: a helper is done, or a message came just after the end of a turn
        this.clearIdleTimer()
        this.settled = false
        this.turn ??= { at: this.now(), steps: 0, stopped: false, prompt: null, error: null }
        this.setState('running')
        this.passOn()
        return
      case 'agent_end':
        if (f.isTerminal !== false && this.turn?.prompt === null) this.end()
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
        return this.onMessage(text(f.messageId), f.message as OmpMessage)
      case 'tool_execution_start':
        return this.onTool(text(f.toolCallId), text(f.toolName), (f.args ?? {}) as Record<string, unknown>)
      case 'tool_execution_end':
        return this.onResult(text(f.toolCallId), (f.result ?? {}) as { content?: OmpBlock[]; details?: unknown }, f.isError === true)
      case 'extension_ui_request':
        return this.onRequest(f)
      case 'host_tool_call':
        return this.onQuestions(f)
      case 'host_tool_cancel':
        return this.withdrawn(text(f.targetId))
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

  private onMessage(messageId: string, m: OmpMessage): void {
    if (m.role === 'user') {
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
      this.turn.error = m.stopReason === 'error' ? clean(m.errorMessage ?? 'It stopped with an error.') : null
    }
    const { usage: u } = m
    if (!u || u.totalTokens <= 0) return
    this.tokens += u.totalTokens
    this.inContext = { tokens: u.totalTokens, input: u.input + u.cacheWrite, cached: u.cacheRead, output: u.output }
  }

  private onTool(id: string, tool: string, args: Record<string, unknown>): void {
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
    const images = (Array.isArray(result.content) ? result.content : []).flatMap((b): ImageAttachment[] => (b.type === 'image' && /^image\/(?:png|jpeg|gif|webp)$/.test(b.mimeType) ? [{ mediaType: b.mimeType as ImageAttachment['mediaType'], data: b.data }] : []))
    this.emit(toResult(id, result.content, isError, saveAttachments(this.deps.filesDir, images, []).pictures))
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
        return this.withdrawn(text(f.targetId))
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
    const requestId = randomUUID()
    this.pending.set(requestId, { ompId: text(f.id), allow: approve, deny: () => (options.includes('Deny') ? answer({ value: 'Deny' }) : cancel()), ...(routine ? { tool } : {}) })
    this.emit({
      kind: 'permission_request', requestId, toolUseId: text(f.toolCallId) || requestId, toolName: name, input, ...(reason ? { reason } : {}),
      ...(routine ? { always: { rules: [toCard(tool, {}, '').name], directories: [], edits: false, lasts: 'session' as const } } : {}),
    })
  }

  /** Its questions, as the tool it was given for that brings them. */
  private onQuestions(f: OmpFrame): void {
    const id = text(f.id)
    const client = this.client!
    const say = (said: string, isError = false) => client.answer({ type: 'host_tool_result', id, result: { content: [{ type: 'text', text: said }] }, ...(isError ? { isError } : {}) })
    if (f.toolName !== ASK_TOOL.name) return say(`There is no tool ${text(f.toolName)}.`, true)
    const questions = questionsIn((f.arguments ?? {}) as Record<string, unknown>)
    if (questions.length === 0) return say('No question was in it. Give a list `questions`, each with a `question` and its `options`.', true)
    this.ask(id, text(f.toolCallId), { questions }, (body) => {
      const answers = (body.updatedInput?.answers ?? {}) as Record<string, unknown>
      say(questions.map((q) => `${q.question}\n${text(answers[q.question]) || '(no answer)'}`).join('\n\n'))
    }, () => say('The user skipped the question. Use your best judgment.'))
  }

  private ask(ompId: string, toolUseId: string, input: { questions: unknown[] }, allow: Pending['allow'], deny: Pending['deny']): void {
    const requestId = randomUUID()
    this.pending.set(requestId, { ompId, allow, deny })
    this.emit({ kind: 'permission_request', requestId, toolUseId: toolUseId || requestId, toolName: 'AskUserQuestion', input })
  }

  /** omp doesn't wait for an answer any more. */
  private withdrawn(ompId: string): void {
    for (const [requestId, p] of this.pending) {
      if (p.ompId !== ompId) continue
      this.pending.delete(requestId)
      this.emit({ kind: 'permission_resolved', requestId, behavior: 'deny' })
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

  private emit(event: AgentEvent): void {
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
