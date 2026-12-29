import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { limitsOf } from '../../src/host-sessions/limits.ts'
import {
  isAntigravityMode,
  isLiveOnly,
  ON_SCREEN,
  type AgentEvent,
  type AntigravityMode,
  type Capabilities,
  type ContextUsage,
  type Effort,
  type EventEnvelope,
  type HostMode,
  type ImageAttachment,
  type McpServerInfo,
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
import { withFiles, type SavedFile } from '../host-sessions/files.ts'
import { BusyError, UnsupportedError, type HostSession, type SessionHooks } from '../host-sessions/host-session.ts'
import { squeeze } from '../host-sessions/tui.ts'
import { callsIn, LogTail, openCalls, resultIn, wordsOf, type LogLine, messageAfter } from './log.ts'
import type { AgyScreen, ScreenAsk } from './screen.ts'
import { BUILTIN, SIGN_IN, usageOf, type AntigravityHost } from './host.ts'
import { AcpClient, AcpError } from './rpc.ts'
import { picks } from '../host-sessions/picks.ts'
import { fillIn, listOf, questionsIn, toCard, toResult } from './tools.ts'
import type { AcpCall, AcpCommand, AcpDone, AcpForm, AcpOption, AcpPermission, AcpStarted, AcpUpdate } from './types.ts'
import type { AgyWindow } from './window.ts'

export interface AntigravitySessionDeps extends SessionHooks {
  host: AntigravityHost
  /** where its pictures and files are */
  filesDir?: string
  idleMs?: number
  /** how long a message that was sent in a window may take to get into the conversation */
  arriveMs?: number
  /** how long what it does by itself has to be quiet to count as done */
  quietMs?: number
}

/** a process takes about 220 MB, and is there again in a second */
const IDLE_MS = 10 * 60_000
/** how long a process may take to save and end, and a message to get into the conversation once it was sent in a window */
const GONE_MS = 6000
const OPEN_MS = 15_000
/** what is said in the window is written down sooner than that */
const STRAY_MS = 3000
const ARRIVE_MS = 8000
/** so many looks in a row have to show that it does nothing: it draws its screen and writes its record one after the other */
const STILL = 2
const STILL_UNANSWERED = 6
const QUIET_MS = 4000
/** how long it may take to stop what it does */
const STOP_MS = 5000
/** what it answers when somebody has to sign in */
const NO_LOGIN = -32000

interface Message {
  uuid: string
  /** as Antigravity gets it */
  text: string
  images: ImageAttachment[]
  said: UserMessage
  /** it is in the conversation, but Antigravity didn't take it yet */
  shown?: boolean
  /** its window has it, and reads it after the step it is at */
  typed?: boolean
}

/** What its window asks right now. */
interface Asked {
  /** what stands there, and which step it is about: the same can be asked twice in a row */
  key: string
  requestId: string | null
  /** no question it is known to ask, but something is in the way */
  odd?: boolean
}

interface Pending {
  allow: (body: PermissionDecisionBody) => void
  deny: () => void
  /** nobody answers any more */
  cancel: () => void
  /** its window takes the answer from nobody else */
  onlyThere?: boolean
}

interface Turn {
  at: number
  steps: Set<string>
  stopped: boolean
  /** it wrote something */
  said: boolean
  /** the last thing somebody said to it was no */
  denied: boolean
  /** /compact, which it does without a word */
  compact: boolean
  error: string | null
}

/** What stands there, and its last line for the list. */
const onScreen = (text: string, asks = 'something in its window') => ({ text, description: asks.split('\n').at(-1) })
/** A question that isn't about anything in the conversation, such as a subagent's. */
const cardOf = (text: string): { name: string; input: Record<string, unknown> } => {
  const command = /^Requesting permission for:\n([\s\S]+)\nRun this command\?$/.exec(text)?.[1]
  return command ? { name: 'Bash', input: { command } } : { name: ON_SCREEN, input: onScreen(text, text) }
}
const ONLY_THERE = 'In tmux, Antigravity saves a new model as the default for all new sessions, too.'
/** A conversation is called after what was said first. */
const shortened = (said: string) => {
  const title = asWritten(said)
  return title.length > 60 ? `${title.slice(0, 57)}…` : title
}
const reasonOf = (err: unknown): string => (err instanceof AcpError && err.code === NO_LOGIN ? SIGN_IN : err instanceof Error ? err.message : String(err))
const ENDS: Record<string, string> = {
  max_tokens: 'The answer was cut off: it reached the most a model may write at once.',
  max_turn_requests: 'It stopped because it had taken too many steps for one message.',
  refusal: 'The model refused to answer.',
}

/** A conversation with Google's Antigravity CLI on the host: an `agy acp` of its own while it is at work, speaking SparkMan's event protocol. */
export class AntigravitySession implements HostSession {
  readonly summary: SessionSummary
  private readonly deps: AntigravitySessionDeps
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
  private commands: readonly AcpCommand[] | null = null
  private turn: Turn | null = null
  /** the message that waits for the process to start */
  private reading: Message | null = null
  /** prompts it hasn't answered: a second one takes over from the first */
  private open = 0
  private readonly calls = new Map<string, { denied: boolean }>()
  /** those that were at work when somebody pressed Stop */
  private readonly halted = new Set<string>()
  /** what it writes right now */
  private part: { id: string; from: string; thinking: boolean; text: string } | null = null
  /** it was told to do something later, or runs something that doesn't end: without the process that is gone */
  private keep = false
  private tokens: number
  private inContext: { used: number; size: number } | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private quietTimer: ReturnType<typeof setTimeout> | null = null
  private closing = false
  /** the window it is open in; it has no process here then */
  private window: AgyWindow | null = null
  /** a window is on its way: nothing else may go on with the conversation */
  private openingAt = 0
  /** what was sent in the window, and isn't in its record yet */
  private sent: Message[] = []
  private sentAt = 0
  /** the calls in the window that haven't given anything back, in the order they were made */
  private made: AcpCall[] = []
  private asked: Asked | null = null
  private still = 0
  /** the last thing in its record is a message nobody answered */
  private unanswered = false
  private strayAt = 0
  private leaving = false
  /** the model its window named last */
  private shown = ''

  constructor(summary: SessionSummary, events: EventEnvelope[], deps: AntigravitySessionDeps) {
    this.summary = summary
    this.events = events
    this.deps = deps
    this.seq = events.at(-1)?.seq ?? 0
    this.tokens = events.reduce((n, { event: e }) => (e.kind === 'turn_end' ? (e.tokens ?? n) : n), 0)
    if (!isAntigravityMode(summary.mode)) summary.mode = 'default'
  }

  get id(): string {
    return this.summary.id
  }

  private get mode(): AntigravityMode {
    return isAntigravityMode(this.summary.mode) ? this.summary.mode : 'default'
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
    return { asks: this.pending.size > 0, since: this.startedAt, tasks: this.keep && this.client ? 1 : 0 }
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
    const typed = this.waiting.filter((m) => m.typed)
    if (this.window && typed.length > 0) {
      const came = await this.window.takeBack(this.inWindow(typed[0]))
      if (!came) throw new BusyError('Antigravity has already read it.')
    }
    const back = this.waiting.filter((m) => !m.shown).map((m) => m.said)
    if (back.length === 0) throw new BusyError('Antigravity has already read it.')
    this.waiting = this.waiting.filter((m) => m.shown)
    for (const m of back) this.emit({ kind: 'queued', on: false, text: m.text })
    return { text: back.flatMap((m) => m.text || []).join('\n\n'), files: back.flatMap((m) => [...(m.pictures ?? []), ...(m.files ?? []).map((f) => f.name)]) }
  }

  decide(requestId: string, body: PermissionDecisionBody): boolean {
    const p = this.pending.get(requestId)
    if (!p) return false
    if (p.onlyThere) throw new BusyError('Antigravity takes the answer to this one only in its window in tmux.')
    this.pending.delete(requestId)
    this.emit({ kind: 'permission_resolved', requestId, behavior: body.behavior, ...(body.always && body.behavior === 'allow' ? { always: true } : {}) })
    if (body.behavior === 'allow') p.allow(body)
    else p.deny()
    this.passOn()
    return true
  }

  async setMode(mode: HostMode): Promise<void> {
    if (!isAntigravityMode(mode)) throw new Error(`Unknown mode: ${mode}`)
    // the window says itself which one it is in
    if (this.window) return void (await this.window.setMode(mode))
    // counts at once, in the middle of a turn too
    if (this.client && !this.starting) await this.client.request('session/set_mode', { sessionId: this.summary.threadId, modeId: mode })
    if (this.summary.mode === mode) return
    this.summary.mode = mode
    this.emit({ kind: 'mode', mode })
    this.changed()
  }

  async setModel(model: string): Promise<void> {
    if (this.window) throw new BusyError(`${ONLY_THERE} If you want that, type /model there.`)
    if (!(await this.deps.host.models()).some((m) => m.value === model)) throw new BusyError('Antigravity doesn’t offer this model.')
    this.summary.model = model
    this.emit({ kind: 'model', model })
    this.changed()
  }

  async setEffort(effort: Effort): Promise<void> {
    if (this.window) throw new BusyError(`${ONLY_THERE} If you want that, type /model there.`)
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
    const typed = this.waiting.some((m) => m.typed)
    if (this.waiting.length > 0) {
      const n = this.waiting.length
      this.waiting = []
      this.emit({ kind: 'queued', on: false })
      this.emit({ kind: 'notice', level: 'info', source: 'antigravity', text: `Dropped ${n} waiting message${n === 1 ? '' : 's'}.` })
    }
    if (this.window) {
      if (this.turn) this.turn.stopped = true
      // it goes away with what it is about
      this.dropAsked()
      return this.window.stop(typed)
    }
    this.dropAsked()
    const { turn, client } = this
    if (!turn || !client) {
      // it is only starting
      this.reading = null
      return this.end(true)
    }
    turn.stopped = true
    client.notify('session/cancel', { sessionId: this.summary.threadId })
    for (const until = Date.now() + STOP_MS; this.turn === turn && this.open > 0 && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20))
    if (this.turn !== turn) return
    // it doesn't listen: the conversation goes on in a new process
    if (this.open > 0) this.stop()
    this.end(true)
  }

  async capabilities(): Promise<Capabilities> {
    const { host } = this.deps
    const commands = (this.commands ?? host.commands).filter((c) => !this.window || c.name !== 'usage')
    const [models, account] = await Promise.all([host.models(), host.account()])
    return {
      commands: commands.map((c) => ({ name: c.name, description: c.description ?? '', argumentHint: c.input?.hint ?? '', ...(BUILTIN.has(c.name) ? { builtin: true } : {}) })),
      terminalCommands: [],
      skills: commands.filter((c) => !BUILTIN.has(c.name)).map((c) => c.name),
      models,
      agents: [],
      account,
      outputStyle: null,
    }
  }

  async context(): Promise<ContextUsage> {
    const saved = this.events.findLast((e) => e.event.kind === 'context')?.event
    const totalTokens = this.inContext?.used ?? (saved?.kind === 'context' ? (saved.tokens ?? 0) : 0)
    const maxTokens = this.inContext?.size ?? 0
    const { model } = this.summary
    const known = model === null ? undefined : (await this.deps.host.models().catch(() => [])).find((m) => m.value === model)
    return { model: known?.displayName ?? model ?? 'Antigravity', totalTokens, maxTokens, percentage: maxTokens > 0 ? (totalTokens / maxTokens) * 100 : 0, categories: [], memoryFiles: [], mcpTools: [] }
  }

  async planUsage(): Promise<PlanUsage> {
    const { host } = this.deps
    return usageOf(limitsOf(await host.plans(), this.summary.model), host.tier)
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
    // one in a window goes on, with what it waits for
    if (!this.window) this.dropAsked()
    this.closing = true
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
      // SparkMan was away, and hasn't looked yet
      if (!this.window && this.summary.transcriptSeq !== undefined && !this.opening) await this.follow()
      if (this.opening) throw new BusyError('It is just being opened in tmux. Send it again in a moment.')
      if (this.window) return await this.write(m)
      const client = await this.ready()
      if (this.reading !== m) return // stopped meanwhile
      await this.configure(client)
      if (this.reading !== m) return
      this.reading = null
      this.turn = this.newTurn(/^\/compact(\s|$)/.test(m.text))
      if (this.turn.compact) this.emit({ kind: 'compacting', on: true })
      this.prompt(client, m)
      this.passOn()
    } catch (err) {
      if (this.reading !== m) return
      this.turn = { ...this.newTurn(), error: reasonOf(err) }
      this.end()
    }
  }

  private newTurn(compact = false): Turn {
    return { at: this.now(), steps: new Set(), stopped: false, said: false, denied: false, compact, error: null }
  }

  private prompt(client: AcpClient, m: Message): void {
    this.open++
    const done = (stop: AcpDone | null, err: unknown) => {
      if (client !== this.client) return
      this.open--
      this.tokens += stop?.usage?.totalTokens ?? 0
      const { turn } = this
      if (this.open > 0) {
        // the next message has taken over, unless that one came while it was about to ask something: then it takes no other
        if (err && turn) this.waiting.unshift({ ...m, shown: true })
        return
      }
      if (!turn) return
      if (err) turn.error = reasonOf(err)
      else if (stop?.stopReason === 'cancelled') turn.stopped = true
      else if (stop && ENDS[stop.stopReason]) this.emit({ kind: 'notice', level: 'warning', source: 'antigravity', text: ENDS[stop.stopReason] })
      this.end()
    }
    const content = [...(m.text ? [{ type: 'text', text: m.text }] : []), ...m.images.map((i) => ({ type: 'image', mimeType: i.mediaType, data: i.data }))]
    client.request<AcpDone>('session/prompt', { sessionId: this.summary.threadId, prompt: content }, null).then((stop) => done(stop, null), (err: unknown) => done(null, err))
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
    const client: AcpClient = new AcpClient('Antigravity', host.start(cwd), {
      update: (u) => client === this.client && this.onUpdate(u as AcpUpdate),
      ask: (method, params, answer) => client === this.client && this.onRequest(method, params, answer),
      end: (reason) => client === this.client && this.gone(reason),
    })
    this.client = client
    this.startedAt = this.now()
    try {
      await client.request('initialize', { protocolVersion: 1, clientInfo: { name: 'SparkMan', version: '1' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } } })
      const kept = summary.threadId
      const lookups = host.lookups?.()
      const mcpServers = lookups ? [lookups.server] : []
      // all of it is already here: it only has to remember, not to say it again
      const resumed = kept
        ? await client.request<AcpStarted>('session/resume', { sessionId: kept, cwd, mcpServers }).catch((err: unknown) => {
            if (err instanceof AcpError && err.code < NO_LOGIN) return null
            throw err
          })
        : null
      const started = resumed ?? (await client.request<AcpStarted>('session/new', { cwd, mcpServers }))
      if (!resumed) {
        summary.threadId = started.sessionId
        if (kept && this.events.some((e) => e.event.kind === 'assistant_text')) this.emit({ kind: 'notice', level: 'warning', source: 'antigravity', text: 'Antigravity’s own record of this conversation is gone, so it doesn’t remember what was said before.' })
      }
      this.options = started.configOptions ?? []
      const tier = started._meta?.antigravity?.tier?.name
      if (tier) host.tier = tier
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

  private valueOf(id: string): string | null {
    return this.options.find((o) => o.id === id)?.currentValue ?? null
  }

  /** Its settings as they are wanted here: a process always starts with its own. */
  private async configure(client: AcpClient): Promise<void> {
    const { summary } = this
    const sessionId = summary.threadId
    const set = async (configId: string, value: string) => {
      const { configOptions } = await client.request<{ configOptions?: AcpOption[] }>('session/set_config_option', { sessionId, configId, value })
      this.options = configOptions ?? this.options.map((o) => (o.id === configId ? { ...o, currentValue: value } : o))
    }
    if (summary.model !== null && summary.model !== this.valueOf('model')) await set('model', summary.model)
    const { effort } = summary.options
    const levels = this.options.find((o) => o.id === 'thought_level')
    if (effort && levels?.currentValue !== effort && levels?.options?.some((o) => o.value === effort)) await set('thought_level', effort)
    if (this.mode !== (this.valueOf('mode') ?? 'default')) await set('mode', this.mode)
  }

  private stop(): void {
    this.clearIdleTimer()
    const { client } = this
    this.forget()
    client?.close()
  }

  private forget(): void {
    this.client = null
    this.startedAt = null
    this.options = []
    this.calls.clear()
    this.open = 0
    this.keep = false
  }

  /** It ended without having been told to. */
  private gone(reason: string): void {
    this.forget()
    this.dropAsked()
    if (!this.turn) return
    this.turn.error = `Antigravity stopped: ${reason}`
    this.end()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  // ---- turns ----

  /** Gives it what was written while it is at work: it goes on with that in mind. Not in the middle of a sentence or while it asks something, and its commands wait until it is done. */
  private passOn(): void {
    if (this.window) return this.typeOn()
    const { client, turn } = this
    if (!client || !turn || turn.stopped || turn.compact || this.open === 0) return
    while (this.part === null && this.pending.size === 0 && this.waiting.length > 0 && !this.waiting[0].text.startsWith('/')) {
      const m = this.waiting.shift()!
      this.arrived(m)
      this.prompt(client, m)
    }
  }

  private arrived(m: Message): void {
    if (m.shown) return
    this.emit({ kind: 'queued', on: false, text: m.said.text })
    this.emit({ kind: 'user', ...m.said })
  }

  private end(stopped = false): void {
    if (this.quietTimer) clearTimeout(this.quietTimer)
    this.quietTimer = null
    this.reading = null
    this.flush()
    // nobody waits for the answers any more
    this.dropAsked()
    const { turn } = this
    this.turn = null
    if (turn) {
      const halted = turn.stopped || stopped
      if (halted) for (const id of this.calls.keys()) this.halted.add(id)
      if (halted) this.calls.clear()
      if (turn.compact) {
        this.emit({ kind: 'compacting', on: false })
        if (!turn.said && !turn.error && !halted) this.emit({ kind: 'notice', level: 'info', source: 'antigravity', text: 'The conversation was summarized to make room.' })
      }
      // a no ends its turn, without a word about it
      if (turn.denied && !turn.error && !halted) this.emit({ kind: 'notice', level: 'info', source: 'antigravity', text: 'Antigravity stopped there. Write what it should do instead.' })
      if (turn.error && !halted) this.emit({ kind: 'error', message: turn.error })
      if (this.inContext) this.emit({ kind: 'context', tokens: this.inContext.used })
      this.emit({ kind: 'turn_end', costUsd: 0, durationMs: this.now() - turn.at, isError: turn.error !== null && !halted, numTurns: turn.steps.size, tokens: this.tokens, ...(halted ? { stopped: true } : {}) })
    }
    if (this.closing) return
    // what its window had and didn't read isn't there any more
    for (const gone of this.waiting.filter((x) => x.typed)) this.emit({ kind: 'queued', on: false, text: gone.said.text })
    this.waiting = this.waiting.filter((x) => !x.typed)
    const m = this.waiting.shift()
    if (!m) return this.settle()
    this.arrived(m)
    void this.begin(m)
  }

  private settle(): void {
    this.setState('idle')
    this.clearIdleTimer()
    if (!this.client || this.keep) return
    const timer = setTimeout(() => {
      if (this.idleTimer === timer && this.summary.state === 'idle') this.stop()
    }, this.deps.idleMs ?? IDLE_MS)
    timer.unref()
    this.idleTimer = timer
  }

  /** It does something nobody just asked for, such as what it was told to do later. It doesn't say when that is over: when it is quiet. */
  private own(): void {
    if (this.window) return this.busy()
    if (this.open > 0 || this.reading) return
    if (!this.turn) {
      this.clearIdleTimer()
      this.turn = this.newTurn()
      this.setState('running')
    }
    if (this.quietTimer) clearTimeout(this.quietTimer)
    this.quietTimer = setTimeout(() => {
      if (this.calls.size > 0 || this.pending.size > 0) this.own()
      else this.end()
    }, this.deps.quietMs ?? QUIET_MS)
    this.quietTimer.unref()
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
    const { windows } = this.deps.host
    if (!windows) throw new UnsupportedError('Opening a session in tmux')
    const { summary } = this
    if (this.window && summary.threadId) return summary.threadId
    if (summary.state === 'running' || this.starting) throw new BusyError('Antigravity is at work. Open it in tmux when it is done.')
    if (!summary.threadId) await this.ready()
    const { client } = this
    const id = summary.threadId!
    this.openingAt = Date.now()
    this.stop()
    await Promise.race([client?.over, new Promise((resolve) => setTimeout(resolve, GONE_MS).unref())])
    summary.transcriptSeq = windows.written(id)
    const level = summary.options.effort
    const known = level && (await this.deps.host.models().catch(() => [])).find((m) => m.value === summary.model)?.supportedEffortLevels?.includes(level)
    if (this.deps.filesDir) mkdirSync(this.deps.filesDir, { recursive: true, mode: 0o700 })
    windows.prepare(id, { cwd: summary.cwd, model: summary.model, ...(known ? { effort: level } : {}), mode: this.mode, ...(this.deps.filesDir ? { filesDir: this.deps.filesDir } : {}) })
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
    const window: AgyWindow | null = windows.join(threadId, this.summary.transcriptSeq, {
      line: (l) => window === this.window && this.onLine(l),
      screen: (s) => window === this.window && this.onScreen(s),
      end: () => window === this.window && this.parted(this.restarting ? 'Antigravity starts anew in its window.' : 'Antigravity was closed in the terminal. This session goes on here.'),
    })
    if (!window) return
    this.window = window
    this.openingAt = 0
    this.startedAt = this.now()
    Object.assign(this, { asked: null, sent: [], still: 0, unanswered: false, strayAt: 0, shown: '' })
    // what it was at when SparkMan went away
    this.made = openCalls(windows.logOf(threadId), this.summary.transcriptSeq)
    for (const c of this.made) this.calls.set(c.toolCallId, { denied: false })
    this.clearIdleTimer()
    this.emit({ kind: 'commands_changed' })
    this.changed()
  }

  /** How much of its record is in here: somebody can have written in a terminal before anybody looked. */
  private known(): number {
    return messageAfter(this.deps.host.windows!.logOf(this.summary.threadId!), this.events.at(-1)?.ts ?? 0)
  }

  /** Somebody goes on with it in a terminal outside tmux: what is said there is added when it comes back. */
  leave(): void {
    if (this.window || !this.deps.host.windows || !this.summary.threadId || this.summary.transcriptSeq !== undefined) return
    this.summary.transcriptSeq = this.known()
    if (this.turn) this.end(true)
    if (this.client) this.stop()
    this.changed()
  }

  /** Antigravity isn't in its window any more, or has another conversation there. */
  private parted(why: string): void {
    this.window?.close()
    this.window = null
    this.startedAt = null
    this.catchUp()
    this.calls.clear()
    this.made = []
    this.asked = null
    this.dropAsked()
    this.emit({ kind: 'notice', level: 'info', source: 'antigravity', text: why })
    this.emit({ kind: 'commands_changed' })
    const lost = this.sent.length > 0 && this.turn
    this.sent = []
    if (this.turn && lost) this.turn.error = 'The message didn’t get into this conversation. Send it again.'
    if (this.turn) this.end(!lost)
    else this.changed()
  }

  /** The window has another conversation open: after /clear or /resume there. */
  private async left(): Promise<void> {
    const { windows } = this.deps.host
    const { threadId } = this.summary
    if (!windows || !threadId || this.leaving) return
    this.leaving = true
    try {
      if (await windows.others(threadId)) {
        await windows.look(true)
        if (this.window) this.parted('Another conversation is open in its window by now. This one goes on here.')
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
    const { windows } = this.deps.host
    const { transcriptSeq, threadId } = this.summary
    if (transcriptSeq === undefined || !threadId || !windows || this.window || this.opening) return
    const had = this.turn
    for (const l of new LogTail(windows.logOf(threadId), transcriptSeq).next()) this.onLine(l)
    delete this.summary.transcriptSeq
    if (!had && this.turn) {
      this.turn.stopped = this.made.length > 0 || this.unanswered
      this.end()
    }
  }

  /** Something is being done in the window. */
  private busy(): void {
    if (this.turn || this.reading) return
    this.clearIdleTimer()
    this.turn = this.newTurn()
    this.setState('running')
  }

  /** Types a message into its window. */
  private async write(m: Message): Promise<void> {
    const word = /^\/([\w-]+)(?=\s|$)/.exec(m.text)?.[1]
    if (word && !(this.commands ?? this.deps.host.commands).some((c) => c.name === word && word !== 'usage')) throw new BusyError(`/${word} can only be used in ${this.window!.name}.`)
    this.reading = null
    this.turn = this.newTurn(word === 'compact')
    if (this.turn.compact) this.emit({ kind: 'compacting', on: true })
    await this.type({ ...m, shown: true })
  }

  /** As its window gets it: a picture by its path, which it looks at itself. */
  private inWindow(m: Message): string {
    const pictures = (m.said.pictures ?? []).flatMap((p) => (this.deps.filesDir ? [`@${path.join(this.deps.filesDir, p)}`] : []))
    return [m.text, ...pictures].filter(Boolean).join('\n')
  }

  private async type(m: Message): Promise<void> {
    const { turn } = this
    if (m.shown) this.sent.push(m)
    this.sentAt = Date.now()
    try {
      await this.window!.send(this.inWindow(m))
      this.sentAt = Date.now()
    } catch (err) {
      this.sent = this.sent.filter((x) => x !== m)
      if (!m.shown) throw err
      if (turn && this.turn === turn) {
        turn.error = reasonOf(err)
        this.end()
      }
    }
  }

  /** What was written while it is at work: its window has a queue of its own for that. Its commands wait until it is done. */
  private typeOn(): void {
    if (!this.turn || this.turn.stopped || this.turn.compact || this.pending.size > 0 || this.asked) return
    for (const m of this.waiting) {
      if (m.typed) continue
      if (m.text.startsWith('/')) return
      m.typed = true
      this.type(m).catch(() => {
        // it goes there when it can, at the end of the turn at the latest
        m.typed = false
      })
    }
  }

  /** A step of the conversation in the window that is done. */
  private onLine(l: LogLine): void {
    if (this.summary.transcriptSeq !== undefined) this.summary.transcriptSeq++
    this.strayAt = 0
    this.still = 0
    if (l.type === 'USER_INPUT') return this.onWords(wordsOf(l))
    if (l.type === 'CHECKPOINT') {
      this.inContext = null
      return this.changed()
    }
    if (l.source !== 'MODEL') return this.changed()
    this.unanswered = false
    if (l.type === 'PLANNER_RESPONSE') {
      this.busy()
      const step = `line-${l.step_index ?? this.seq}`
      if (l.thinking) this.onText(l.thinking, step, true)
      if (l.content) this.onText(l.content, step, false)
      this.flush()
      this.turn?.steps.add(step)
      const used = (l.input_tokens ?? 0) + (l.cache_read_tokens ?? 0) + (l.output_tokens ?? 0)
      this.tokens += used
      // so much fits into Google's; it doesn't write that down
      if (used > 0) this.inContext = { used, size: this.inContext?.size || (l.model?.startsWith('gemini-') ? 1_048_576 : 0) }
      for (const call of callsIn(l)) {
        this.made.push(call)
        this.onCall(call)
      }
      return this.changed()
    }
    const call = this.made.shift()
    if (call) this.onCall(resultIn(l, call))
    this.changed()
  }

  /** Somebody wrote something: here or in the window. Messages that waited come as one. */
  private onWords(text: string): void {
    const words = this.mode === 'plan' ? text.replace(/^\/plan /, '') : text
    let left = squeeze(words)
    const mine: Message[] = []
    // two that were sent at once can be written down the other way around
    const open = [...this.sent, ...this.waiting.filter((x) => x.typed)].map((m) => ({ m, its: squeeze(this.inWindow(m)) })).sort((x, y) => y.its.length - x.its.length)
    for (let hit; left && (hit = open.find(({ m, its }) => its && !mine.includes(m) && left.startsWith(its))); left = left.slice(hit.its.length)) mine.push(hit.m)
    this.unanswered = true
    this.sent = this.sent.filter((m) => !mine.includes(m))
    this.waiting = this.waiting.filter((m) => !mine.includes(m))
    for (const m of mine) this.arrived(m)
    if (mine.length === 0) {
      if (this.summary.title === 'New session' && words) this.summary.title = shortened(asWritten(words).split('\n')[0])
      this.emit({ kind: 'user', text: words, uuid: randomUUID() })
    }
    this.busy()
    if (/^\/compact(\s|$)/.test(words) && this.turn && !this.turn.compact) {
      this.turn.compact = true
      this.emit({ kind: 'compacting', on: true })
    }
    this.changed()
  }

  private onScreen(s: AgyScreen): void {
    if (s.settings) this.adopt(s.settings)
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
    const { turn } = this
    if (!turn) return
    // it can't be told what goes on there: a list somebody opened, or something it wants
    if (s.kind === 'other') {
      if (++this.still === STILL_UNANSWERED && !turn.stopped) this.onAsk({ kind: 'ask', id: s.id, text: s.text, options: [], after: '' }, true)
      return
    }
    if (s.interrupted && !turn.denied) turn.stopped = true
    if (++this.still < (this.unanswered && !s.interrupted && !turn.compact ? STILL_UNANSWERED : STILL)) return
    if (!turn.said && !turn.stopped && !turn.denied && !turn.compact && turn.steps.size === 0) this.emit({ kind: 'notice', level: 'warning', source: 'antigravity', text: `Antigravity ended without an answer. ${this.window?.name ?? 'Its window'} may say why.` })
    this.made = []
    this.calls.clear()
    this.end()
  }

  /** It works, and nobody here has seen why: SparkMan was away, or it is about another conversation. */
  private stray(): void {
    const { windows } = this.deps.host
    const { threadId } = this.summary
    if (!windows || !threadId || this.leaving) return
    this.strayAt ||= Date.now()
    const long = Date.now() - this.strayAt > STRAY_MS
    void windows.others(threadId).then((others) => {
      if (!this.window || this.turn || !this.strayAt) return
      if (!others) this.busy()
      else if (long) void this.left()
    })
  }

  /** The model and the mode, which somebody can change in the window. */
  private adopt({ mode, model, effort }: NonNullable<AgyScreen['settings']>): void {
    const { summary } = this
    if (mode !== summary.mode) {
      summary.mode = mode
      this.emit({ kind: 'mode', mode })
      this.changed()
    }
    const now = `${model} ${effort}`
    if (model === null || now === this.shown) return
    this.shown = now
    void this.deps.host.models().then((all) => {
      const known = all.find((m) => m.displayName === model)
      if (!this.window || !known) return
      if (known.value !== summary.model) {
        summary.model = known.value
        this.emit({ kind: 'model', model: known.value })
      }
      const level = known.supportedEffortLevels?.find((e) => e === effort)
      if (level && level !== (summary.options.effort ?? known.defaultEffort)) {
        summary.options = { ...summary.options, effort: level }
        this.emit({ kind: 'effort', effort: level })
      }
      this.changed()
    }, () => (this.shown = ''))
  }

  /** What it asks was answered, there or here. */
  private answered(): void {
    const { asked } = this
    this.asked = null
    if (!asked?.requestId || !this.pending.delete(asked.requestId)) return
    this.emit({ kind: 'permission_resolved', requestId: asked.requestId, behavior: 'allow', elsewhere: true })
  }

  private onAsk(s: ScreenAsk, odd = false): void {
    // the one it is about says so on the screen: a path or a command, broken into lines
    const there = squeeze(s.text)
    const about = s.question
      ? this.made.find((c) => c.name === 'ask_question')
      : this.made.find((c) => [c.rawInput?.CommandLine, c.rawInput?.Path].some((v) => typeof v === 'string' && v !== '' && there.includes(squeeze(v).slice(0, 60))))
    // its questions are one card, whichever of them is on the screen
    const key = `${s.question ? 'questions' : s.id} ${about?.toolCallId ?? ''}`
    if (this.asked?.key === key) return
    if (this.asked) this.answered()
    this.asked = { key, requestId: null, ...(odd ? { odd } : {}) }
    if (this.turn?.stopped) return
    this.busy()
    const failed = (err: unknown) => {
      this.emit({ kind: 'notice', level: 'warning', source: 'antigravity', text: reasonOf(err) })
      // it is asked again if it is still there
      if (this.asked?.key === key) this.asked = null
    }
    const { window } = this
    const press = (o: { key: string } | undefined) => void (o ? window!.press(s.id, o.key).catch(failed) : undefined)
    const yes = s.options.find((o) => /^Yes\b/.test(o.label) && !/\balways\b/i.test(o.label))
    const no = s.options.find((o) => /^No\b/.test(o.label))
    const always = s.options.find((o) => /\balways allow in this conversation\b/i.test(o.label))
    const questions = about?.name === 'ask_question' ? listOf(about) : []
    const cancel = () => {}
    if (questions.length > 0 && s.question?.of === questions.length) {
      const allow = (body: PermissionDecisionBody) => void window!.fill(picks(questions, (body.updatedInput?.answers ?? {}) as Record<string, unknown>)).catch(failed)
      this.ask(about!.toolCallId, 'AskUserQuestion', { questions }, { allow, deny: () => void window!.skip().catch(failed), cancel })
    } else if (yes && no) {
      const { name, input } = about ? toCard(about, this.summary.cwd) : cardOf(s.text)
      const rule = always && /'([^']+)'/.exec(always.label)?.[1]
      this.ask(about?.toolCallId ?? '', name, input, {
        allow: (body) => press(body.always && rule ? always : yes),
        deny: () => {
          const call = about && this.calls.get(about.toolCallId)
          if (call) call.denied = true
          if (this.turn) this.turn.denied = true
          press(no)
        },
        cancel,
      }, rule ? { always: { rules: [`${rule} …`], directories: [], edits: false, lasts: 'session' } } : {})
    } else this.ask(about?.toolCallId ?? '', ON_SCREEN, onScreen([s.text, ...s.options.map((o) => `${o.key}. ${o.label}`)].join('\n'), s.options.length > 0 ? s.text : undefined), { allow: cancel, deny: cancel, cancel, onlyThere: true }, { onlyThere: true })
    this.asked.requestId = [...this.pending.keys()].at(-1) ?? null
  }

  // ---- what it says ----

  private onUpdate(u: AcpUpdate | undefined): void {
    switch (u?.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        this.own()
        return this.onText(u.content.text ?? '', u.messageId ?? '', u.sessionUpdate === 'agent_thought_chunk')
      case 'tool_call':
      case 'tool_call_update':
        return this.onCall(u)
      case 'usage_update':
        this.inContext = { used: u.used, size: u.size }
        return
      case 'available_commands_update':
        // it says the same ones several times over
        if (JSON.stringify(u.availableCommands) === JSON.stringify(this.commands)) return
        this.commands = u.availableCommands
        this.deps.host.commands = u.availableCommands
        return this.emit({ kind: 'commands_changed' })
      case 'current_mode_update':
        // it leaves the plan by itself once it is told to go ahead
        if (this.starting || !isAntigravityMode(u.currentModeId)) return
        this.options = this.options.map((o) => (o.id === 'mode' ? { ...o, currentValue: u.currentModeId } : o))
        if (u.currentModeId === this.summary.mode) return
        this.summary.mode = u.currentModeId
        this.emit({ kind: 'mode', mode: u.currentModeId })
        return this.changed()
    }
  }

  private onText(text: string, step: string, thinking: boolean): void {
    const from = `${step}${thinking ? ' thinking' : ''}`
    if (this.part?.from !== from) {
      this.flush()
      this.part = { id: randomUUID(), from, thinking, text: '' }
      this.turn?.steps.add(step)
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
    // it links files as file:///srv/notes.md, which a browser doesn't open: by its path, SparkMan does
    const text = part?.text.trimEnd().replace(/\]\(file:\/\/(?=\/)/g, '](')
    if (!part || !text) return
    if (this.turn && !part.thinking) Object.assign(this.turn, { said: true, denied: false })
    if (!part.thinking) this.emit({ kind: 'assistant_text', messageId: part.id, text })
    else if (this.summary.showThinking) this.emit({ kind: 'thinking', messageId: part.id, text })
  }

  private onCall(call: AcpCall): void {
    const id = call.toolCallId
    const known = this.calls.get(id)
    const over = call.status === 'completed' || call.status === 'failed'
    if (this.halted.has(id) || (!known && this.turn?.stopped)) return
    // a command that ends in the background is nothing it begins
    if (!known || this.turn) this.own()
    // its questions are a card of their own
    if (call.name === 'ask_question') return
    if (!known) {
      this.flush()
      this.calls.set(id, { denied: false })
      const { name, input } = toCard(call, this.summary.cwd)
      this.emit({ kind: 'tool_use', toolUseId: id, name, input })
    }
    if (!over) return
    this.calls.delete(id)
    if (call.status === 'completed' && (call.name === 'schedule' || call.rawInput?.IsDaemon === true)) this.keep = true
    this.emit(toResult(call, known?.denied === true))
    this.passOn()
  }

  // ---- what it asks ----

  private onRequest(method: string, params: unknown, answer: (result: unknown) => void): boolean {
    if (method === 'session/request_permission') this.onPermission(params as AcpPermission, answer)
    else if (method === 'elicitation/create') this.onForm(params as AcpForm, answer)
    else return false
    return true
  }

  private onPermission({ toolCall, options }: AcpPermission, answer: (result: unknown) => void): void {
    this.onCall(toolCall)
    const pick = (kind: string) => {
      const o = options.find((x) => x.kind === kind)
      answer({ outcome: o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' } })
    }
    const { name, input } = toCard(toolCall, this.summary.cwd)
    if (this.deps.host.lookups?.()?.tools.includes(name)) return pick('allow_once')
    this.ask(toolCall.toolCallId, name, input, {
      allow: () => pick('allow_once'),
      deny: () => {
        const call = this.calls.get(toolCall.toolCallId)
        if (call) call.denied = true
        if (this.turn) this.turn.denied = true
        pick('reject_once')
      },
      cancel: () => answer({ outcome: { outcome: 'cancelled' } }),
    })
  }

  private onForm(form: AcpForm, answer: (result: unknown) => void): void {
    const questions = questionsIn(form)
    if (questions.length === 0) {
      const text = form.url ? `Antigravity wants you to open ${form.url}` : 'Antigravity showed a form that SparkMan has no place for: it goes on without an answer.'
      this.emit({ kind: 'notice', level: form.url ? 'info' : 'warning', source: 'antigravity', text })
      return answer({ action: 'cancel' })
    }
    const card = { questions: questions.map(({ question, multiSelect, options }) => ({ question, multiSelect, options })) }
    this.ask(form.toolCallId ?? '', 'AskUserQuestion', card, {
      allow: (body) => answer({ action: 'accept', content: fillIn(form, questions, (body.updatedInput?.answers ?? {}) as Record<string, unknown>) }),
      deny: () => answer({ action: 'decline' }),
      cancel: () => answer({ action: 'cancel' }),
    })
  }

  private ask(toolUseId: string, toolName: string, input: Record<string, unknown>, how: Pending, more: Pick<Extract<AgentEvent, { kind: 'permission_request' }>, 'always' | 'onlyThere'> = {}): void {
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
