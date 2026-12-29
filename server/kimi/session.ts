import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  isKimiMode,
  ON_SCREEN,
  isLiveOnly,
  type AgentEvent,
  type Capabilities,
  type ContextUsage,
  type Effort,
  type EventEnvelope,
  type HostMode,
  type ImageAttachment,
  type KimiMode,
  type McpActionBody,
  type McpServerInfo,
  type PermissionDecisionBody,
  type PlanUsage,
  type PluginActionBody,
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
import { picks } from '../host-sessions/picks.ts'
import { LineTail } from '../host-sessions/tail.ts'
import { squeeze } from '../host-sessions/tui.ts'
import { isBuiltin, toUsage, type KimiHost } from './host.ts'
import { WireReader } from './reader.ts'
import { KimiError } from './rpc.ts'
import type { KimiScreen } from './screen.ts'
import { questionsOf } from './tools.ts'
import type { KapFrame, KapInteraction, KapSession, WireLine } from './types.ts'
import type { KimiWindow } from './window.ts'

export interface KimiSessionDeps extends SessionHooks {
  host: KimiHost
  /** where its pictures and files are */
  filesDir?: string
  idleMs?: number
  /** how often its record is looked at */
  pollMs?: number
  /** how long a message that was sent may take to get into the conversation */
  arriveMs?: number
}

const IDLE_MS = 10 * 60_000
const POLL_MS = 200
const ARRIVE_MS = 10_000
/** how long it may take to stop what it does, and to let go of a conversation */
const STOP_MS = 6000
const OPEN_MS = 15_000
/** so many looks in a row have to show that its window does nothing, though its record says so */
const STILL = 8

/** its answers when somebody else has the conversation right now, when it changed without it, and when it is gone */
const LOCKED = 40931
const CHANGED = 40932
const NOT_FOUND = 40401
const TOO_LATE = new Set([40404, 40902])

interface Message {
  uuid: string
  /** as Kimi gets it */
  text: string
  images: ImageAttachment[]
  said: UserMessage
  /** it stands in the conversation here already */
  shown?: boolean
  /** Kimi has it, and gets to it after the step it is at */
  passed?: boolean
}

interface Asked {
  toolName: string
  input: Record<string, unknown>
}

/** A subagent that works: what it asks is in a record of its own. */
interface Helper {
  tail: LineTail<WireLine>
  reader: WireReader
}

/** A conversation is called after what was said first. */
const shortened = (said: string) => {
  const title = asWritten(said)
  return title.length > 60 ? `${title.slice(0, 57)}…` : title
}
const reasonOf = (err: unknown): string => (err instanceof KimiError && err.code === LOCKED ? 'This session is open in another program right now. Go on there, or close it there first.' : err instanceof Error ? err.message : String(err))
const commandIn = (text: string) => {
  const m = /^\/([\w:.-]+)(?:\s+([^]*))?$/.exec(text)
  return m ? { name: m[1], args: (m[2] ?? '').trim() } : null
}
/** what an approval is about, as its window shows it */
const aboutOf = ({ input }: Asked): string | null => [input.command, input.file_path, input.url].find((v): v is string => typeof v === 'string' && v !== '') ?? null

/**
 * A conversation with Kimi Code on the host, speaking SparkMan's event protocol. What was said comes from Kimi's own
 * record, whoever said it; the server that Kimi has for other programs starts the turns, says word by word what is being
 * written, and takes the answers. Is the session open in a tmux window, SparkMan types there instead.
 */
export class KimiSession implements HostSession {
  readonly summary: SessionSummary
  private readonly deps: KimiSessionDeps
  private readonly events: EventEnvelope[]
  private seq: number
  private readonly listeners = new Map<(env: EventEnvelope) => void, (() => void) | undefined>()
  private readonly pending = new Map<string, Asked>()
  /** what was answered here; Kimi says so once more */
  private readonly answered = new Set<string>()
  private waiting: Message[] = []
  /** the message a turn is to begin with, until Kimi's record has it */
  private reading: Message | null = null
  private readingAt = 0
  private reader: WireReader | null = null
  private tail: LineTail<WireLine> | null = null
  private readonly helpers = new Map<string, Helper>()
  /** the server tells what goes on in it */
  private followed = false
  private following: Promise<void> | null = null
  private startedAt: number | null = null
  /** it writes text right now: a message would cut it off */
  private writing = false
  /** which text is being written, by its place: thoughts aren't shown while they come */
  private readonly texts = new Set<string>()
  /** what its commands are called that run, by the call that started them */
  private readonly running = new Map<string, string>()
  private stopping = false
  private poll: ReturnType<typeof setTimeout> | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private closing = false
  /** the window it is open in; the server has nothing to do with it then */
  private window: KimiWindow | null = null
  /** a window is on its way: nothing else may go on with the conversation */
  private openingAt = 0
  private still = 0
  private leaving = false
  /** a terminal outside tmux has it */
  private away = false

  constructor(summary: SessionSummary, events: EventEnvelope[], deps: KimiSessionDeps) {
    this.summary = summary
    this.events = events
    this.deps = deps
    this.seq = events.at(-1)?.seq ?? 0
    // a fork has its parent's until it begins
    if (summary.forkAt) {
      delete summary.threadId
      delete summary.transcriptSeq
    }
    if (!isKimiMode(summary.mode)) summary.mode = 'manual'
  }

  get id(): string {
    return this.summary.id
  }

  private get mode(): KimiMode {
    return isKimiMode(this.summary.mode) ? this.summary.mode : 'manual'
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
    return { asks: this.pending.size > 0, since: this.startedAt, tasks: this.followed || this.window ? (this.reader?.tasks.size ?? 0) : 0 }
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
      // one that works towards a goal never gets to the end by itself
      const goal = this.followed && /^\/goal\s+(pause|clear)$/.exec(m.text)?.[1]
      if (goal) {
        this.emit({ kind: 'user', ...said })
        this.tell('POST', `/sessions/${this.summary.threadId}/profile`, { agent_config: { goal_control: GOAL[goal] } }).catch((err: unknown) => this.note(reasonOf(err), 'warning'))
        return
      }
      const { text: _, ...rest } = said
      this.waiting.push(m)
      this.emit({ kind: 'queued', on: true, text: trimmed, message: rest })
      this.passOn()
      return
    }
    void this.begin(m)
  }

  async takeBack(): Promise<TakenBack> {
    if (this.window) {
      const typed = this.waiting.filter((m) => m.passed)
      const came = typed.length > 0 ? await this.window.takeBack(typed.length) : 0
      // the last ones come first
      for (const m of typed.slice(typed.length - came)) m.passed = false
    }
    const back = this.waiting.filter((m) => !m.passed).map((m) => m.said)
    if (back.length === 0) throw new BusyError('Kimi has already read it.')
    this.waiting = this.waiting.filter((m) => m.passed)
    for (const m of back) this.emit({ kind: 'queued', on: false, text: m.text })
    return { text: back.flatMap((m) => m.text || []).join('\n\n'), files: back.flatMap((m) => [...(m.pictures ?? []), ...(m.files ?? []).map((f) => f.name)]) }
  }

  decide(requestId: string, body: PermissionDecisionBody): boolean {
    const asked = this.pending.get(requestId)
    if (!asked) return false
    if (asked.toolName === ON_SCREEN) throw new BusyError('Kimi takes the answer to this one only in its window in tmux.')
    this.pending.delete(requestId)
    this.answered.add(requestId)
    this.emit({ kind: 'permission_resolved', requestId, behavior: body.behavior, ...(body.forSession && body.behavior === 'allow' ? { always: true } : {}) })
    const done = this.window ? this.answerThere(this.window, asked, body) : this.answer(requestId, asked, body)
    done.catch((err: unknown) => {
      if (err instanceof KimiError && TOO_LATE.has(err.code)) return
      this.note(reasonOf(err), 'warning')
      // it still waits for an answer
      if (!this.asksFor(requestId)) return
      this.answered.delete(requestId)
      const again = randomUUID()
      this.askedAs.set(again, requestId)
      this.pending.set(again, asked)
      this.emit({ kind: 'permission_request', requestId: again, toolUseId: again, toolName: asked.toolName, input: asked.input })
    })
    return true
  }

  /** a question that had to be asked again here, by Kimi's own name of it */
  private readonly askedAs = new Map<string, string>()

  private asksFor(requestId: string): boolean {
    return [this.reader, ...[...this.helpers.values()].map((h) => h.reader)].some((r) => r?.asks.has(this.askedAs.get(requestId) ?? requestId))
  }

  private async answer(shownAs: string, asked: Asked, body: PermissionDecisionBody): Promise<void> {
    const requestId = this.askedAs.get(shownAs) ?? shownAs
    const { threadId } = this.summary
    const at = `/sessions/${threadId}/interactions`
    const yes = body.behavior === 'allow'
    if (asked.toolName === 'AskUserQuestion') {
      if (!yes) return void (await this.tell('POST', `${at}/${requestId}`, { kind: 'question', dismissed: true }))
      const { items } = await this.tell<{ items: KapInteraction[] }>('GET', at)
      const its = items.find((i) => i.interaction_id === requestId)
      if (its?.kind !== 'question') throw new KimiError(40404, 'Kimi doesn’t ask this any more.')
      const questions = questionsOf(asked.input.questions)
      const picked = picks(questions, (body.updatedInput?.answers ?? {}) as Record<string, unknown>)
      const answers = Object.fromEntries(
        its.request.questions.map((q, n) => {
          const { options, words } = picked[n] ?? { options: [] }
          const ids = options.flatMap((o) => q.options[o]?.id ?? [])
          if (words) return [q.id, q.multi_select && ids.length > 0 ? { kind: 'multi_with_other', option_ids: ids, other_text: words } : { kind: 'other', text: words }]
          if (ids.length === 0) return [q.id, { kind: 'skipped' }]
          return [q.id, q.multi_select ? { kind: 'multi', option_ids: ids } : { kind: 'single', option_id: ids[0] }]
        }),
      )
      return void (await this.tell('POST', `${at}/${requestId}`, { kind: 'question', answers }))
    }
    // first, so that it doesn't ask about its first step
    if (yes && isKimiMode(body.mode) && body.mode !== 'plan') await this.tell('POST', `/sessions/${threadId}/profile`, { agent_config: { permission_mode: body.mode } })
    await this.tell('POST', `${at}/${requestId}`, {
      kind: 'approval',
      decision: yes ? 'approved' : 'rejected',
      ...(yes && body.forSession ? { scope: 'session' } : {}),
      ...(yes && body.choice ? { selected_label: body.choice } : {}),
      ...(!yes && body.message && asked.toolName === 'ExitPlanMode' ? { feedback: body.message } : {}),
    })
  }

  private async answerThere(window: KimiWindow, asked: Asked, body: PermissionDecisionBody): Promise<void> {
    const yes = body.behavior === 'allow'
    if (asked.toolName === 'AskUserQuestion') {
      const questions = questionsOf(asked.input.questions)
      if (!yes) return window.skip(questions[0].question)
      return window.fill(questions[0].question, picks(questions, (body.updatedInput?.answers ?? {}) as Record<string, unknown>))
    }
    const choice = body.choice?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    await window.press(aboutOf(asked), !yes ? /^Reject$/ : choice ? new RegExp(`^${choice}`) : body.forSession ? /^Approve for this session/ : /^Approve(?: once)?$/)
    if (yes && isKimiMode(body.mode) && body.mode !== 'plan') await window.setMode(body.mode)
  }

  async setMode(mode: HostMode): Promise<void> {
    if (!isKimiMode(mode)) throw new Error(`Unknown mode: ${mode}`)
    // the window says itself which one it is in
    if (this.window) return void (await this.window.setMode(mode))
    // counts at once, in the middle of a turn too
    if (this.followed) await this.tell('POST', `/sessions/${this.summary.threadId}/profile`, { agent_config: modeConfig(mode) })
    this.adopt({ mode })
  }

  async setModel(model: string): Promise<void> {
    const known = (await this.deps.host.models()).find((m) => m.value === model)
    if (!known) throw new BusyError('Kimi doesn’t offer this model.')
    const { effort } = this.summary.options
    const level = effort && known.supportedEffortLevels?.includes(effort) ? effort : known.defaultEffort
    if (this.window) return void (await this.window.setModel(known.displayName, level))
    if (this.followed) await this.tell('POST', `/sessions/${this.summary.threadId}/profile`, { agent_config: { model, ...(level ? { thinking: level } : {}) } })
    this.adopt({ model, ...(level && effort && level !== effort ? { effort: level } : {}) })
  }

  async setEffort(effort: Effort): Promise<void> {
    if (this.window) {
      const now = (await this.deps.host.models()).find((m) => m.value === this.summary.model)
      if (!now) throw new BusyError(`Change it in ${this.window.name} with /model.`)
      return void (await this.window.setModel(now.displayName, effort))
    }
    if (this.followed) await this.tell('POST', `/sessions/${this.summary.threadId}/profile`, { agent_config: { thinking: effort } })
    this.adopt({ effort })
  }

  async setShowThinking(enabled: boolean): Promise<void> {
    this.summary.showThinking = enabled
    this.emit({ kind: 'show_thinking', enabled })
    this.changed()
  }

  async interrupt(): Promise<void> {
    const typed = this.waiting.filter((m) => m.passed).length
    if (this.waiting.length > 0) {
      const n = this.waiting.length
      this.waiting = []
      this.emit({ kind: 'queued', on: false })
      this.note(`Dropped ${n} waiting message${n === 1 ? '' : 's'}.`)
    }
    this.stopping = true
    if (this.window) return this.window.stop(typed)
    // it is only starting
    if (this.reading && !this.followed) {
      this.reading = null
      return this.stopped()
    }
    await this.tell('POST', `/sessions/${this.summary.threadId}:cancel`, {})
    for (const until = Date.now() + STOP_MS; this.summary.state === 'running' && Date.now() < until; await nap(30)) this.look()
    // it doesn't listen, or there was nothing to stop
    if (this.summary.state === 'running') this.stopped()
  }

  /** The end of a turn that Kimi doesn't say anything about. */
  private stopped(error?: string): void {
    const cut = this.reader?.close() ?? []
    this.reading = null
    if (cut.length === 0) cut.push({ kind: 'turn_end', costUsd: 0, durationMs: 0, isError: error !== undefined, numTurns: 0, tokens: this.reader?.tokens ?? 0, ...(error === undefined ? { stopped: true } : {}) })
    if (error !== undefined) this.emit({ kind: 'error', message: error })
    for (const e of cut) this.heard(e.kind === 'turn_end' && error !== undefined ? { ...e, isError: true, stopped: false } : e)
  }

  async capabilities(): Promise<Capabilities> {
    const { host } = this.deps
    const { threadId } = this.summary
    // one in a window is asked for by the folder's, so that the server leaves the session alone
    const [models, account, commands] = await Promise.all([host.models(), host.account(), host.commands(this.followed && threadId ? threadId : undefined)])
    return { commands, terminalCommands: [], skills: commands.filter((c) => !isBuiltin(c.name)).map((c) => c.name), models, agents: [], account, outputStyle: null }
  }

  async context(): Promise<ContextUsage> {
    this.attach()
    const { model, threadId } = this.summary
    const known = model === null ? undefined : (await this.deps.host.models().catch(() => [])).find((m) => m.value === model)
    const its = this.followed && threadId ? await this.tell<{ tokens: { used: number; max: number }; groups: { role: string; tokens: number }[] }>('GET', `/sessions/${threadId}/context/summary?agent_id=main`).catch(() => null) : null
    const totalTokens = its?.tokens.used ?? this.reader?.used ?? 0
    const maxTokens = its?.tokens.max ?? (await this.deps.host.contextOf(model).catch(() => 0))
    const categories = (its?.groups ?? []).filter((g) => g.tokens > 0).map((g) => ({ name: GROUPS[g.role]?.name ?? g.role, tokens: g.tokens, color: GROUPS[g.role]?.color ?? 'gray' }))
    return { model: known?.displayName ?? model ?? 'Kimi', totalTokens, maxTokens, percentage: maxTokens > 0 ? (totalTokens / maxTokens) * 100 : 0, categories, memoryFiles: [], mcpTools: [] }
  }

  async planUsage(): Promise<PlanUsage> {
    const [first] = await this.deps.host.plans()
    return first?.usage ? { ...first.usage, subscriptionType: first.plan ?? null } : toUsage({ kind: 'error' })
  }

  async reloadSkills(): Promise<string[]> {
    if (this.followed && this.summary.state === 'idle') await this.tell('POST', `/sessions/${this.summary.threadId}:reload`, {})
    this.emit({ kind: 'commands_changed' })
    return (await this.capabilities()).skills
  }

  async setProfile(): Promise<void> {
    throw new UnsupportedError('Choosing a profile')
  }

  mcpServers(): Promise<McpServerInfo[]> {
    return this.deps.host.mcpServers()
  }

  async mcpAction(name: string, action: McpActionBody['action']): Promise<void> {
    await this.deps.host.mcpAction(name, action === 'reconnect' ? null : action === 'enable')
  }

  async stopTask(taskId: string): Promise<void> {
    const task = this.reader?.tasks.get(taskId)
    if (!task) throw new BusyError('It has ended already.')
    if (this.window) throw new BusyError(`It runs in ${this.window.name}. Stop it there with /tasks.`)
    await this.order({ type: 'task.stop', task_id: task.taskId })
  }

  async toBackground(toolUseId: string): Promise<boolean> {
    if (this.window) throw new BusyError(`It runs in ${this.window.name}. Press Ctrl+B there.`)
    const task_id = this.running.get(toolUseId)
    if (!task_id) return false
    await this.order({ type: 'task.background', task_id })
    return true
  }

  private async order(f: Record<string, unknown>): Promise<void> {
    const { code, msg } = await this.deps.host.server.command({ ...f, session_id: this.summary.threadId, agent_id: 'main' })
    if (code !== 0) throw new KimiError(code, msg ?? 'Kimi didn’t do it.')
  }

  async rewind(): Promise<RewindResult> {
    throw new UnsupportedError('Rewinding files')
  }

  plugins(): Promise<PluginInfo[]> {
    return this.deps.host.plugins()
  }

  async pluginAction(id: string, action: PluginActionBody['action']): Promise<void> {
    await this.deps.host.pluginAction(id, action)
    if (this.followed && this.summary.state === 'idle') await this.tell('POST', `/sessions/${this.summary.threadId}:reload`, {}).catch(() => undefined)
    this.emit({ kind: 'commands_changed' })
  }

  renamed(): void {
    // a window keeps the name it has: the server may not write to it now
    if (this.followed) this.tell('POST', `/sessions/${this.summary.threadId}/profile`, { title: this.summary.title }).catch(() => undefined)
  }

  async release(): Promise<void> {
    throw new UnsupportedError('Moving a session to a terminal')
  }

  close(): void {
    this.closing = true
    if (this.poll) clearTimeout(this.poll)
    this.expecting(false)
    this.window?.close()
    this.unfollow()
    const ended = [...this.listeners.values()]
    this.listeners.clear()
    for (const fn of ended) fn?.()
  }

  // ---- the server ----

  /** Asks the server something about this conversation. It has to read it anew when a terminal went on with it. */
  private async tell<T = unknown>(method: string, at: string, body?: unknown): Promise<T> {
    const { server } = this.deps.host
    try {
      return await server.request<T>(method, at, body)
    } catch (err) {
      if (!(err instanceof KimiError) || err.code !== CHANGED) throw err
      await server.request('POST', `/sessions/${this.summary.threadId}:reload`, {})
      return server.request<T>(method, at, body)
    }
  }

  private async begin(m: Message): Promise<void> {
    this.reading = m
    this.readingAt = Date.now()
    this.stopping = false
    if (!m.shown) this.emit({ kind: 'user', ...m.said })
    m.shown = true
    this.setState('running')
    try {
      // SparkMan was away, and hasn't looked yet
      if (!this.window && !this.opening) await this.follow()
      if (this.opening) throw new BusyError('It is just being opened in tmux. Send it again in a moment.')
      if (this.window) return await this.write(m)
      await this.ready()
      if (this.reading !== m) return // stopped meanwhile
      await this.configure()
      if (this.reading !== m) return
      this.readingAt = Date.now()
      if (await this.command(m)) return
      await this.tell('PUT', this.promptAt(m), { content: contentOf(m) })
    } catch (err) {
      if (this.reading === m) this.stopped(reasonOf(err))
    }
  }

  private sayGoal(): void {
    const goal = this.reader?.goal
    this.note(goal ? `Goal: “${goal.objective}”, ${goal.status}.` : 'No goal is set. Write one after /goal, and Kimi works until it is reached.')
  }

  private promptAt(m: Message): string {
    return `/sessions/${this.summary.threadId}/prompts/${m.uuid}`
  }

  /** What is a command in a terminal is a request of its own here; false for an ordinary message. */
  private async command(m: Message): Promise<boolean> {
    const c = commandIn(m.text)
    if (!c) return false
    const at = `/sessions/${this.summary.threadId}`
    if (c.name === 'compact') {
      // it says when it begins, and when it is over
      await this.tell('POST', `${at}:compact`, c.args ? { instruction: c.args } : {})
      return true
    }
    if (c.name === 'goal') {
      const control = GOAL[c.args]
      if (c.args === '') this.sayGoal()
      else if (control) await this.tell('POST', `${at}/profile`, { agent_config: { goal_control: control } })
      else {
        await this.tell('POST', `${at}/profile`, { agent_config: { goal_objective: c.args } })
        await this.tell('PUT', this.promptAt(m), { content: [{ type: 'text', text: c.args }] })
        return true
      }
      this.look()
      if (control !== 'resume' || !this.reader?.goal) this.nothingCame()
      return true
    }
    const known = (await this.deps.host.commands(this.summary.threadId)).some((k) => k.name === c.name)
    // a path is no command
    if (!known && /^\/[\w.-]+\//.test(m.text)) return false
    if (!known) throw new BusyError(`Kimi has no command /${c.name} here. Some can only be used in a terminal.`)
    await this.tell('POST', `${at}/skills/${encodeURIComponent(c.name)}:activate`, { args: c.args, prompt_id: m.uuid })
    return true
  }

  /** The server has the conversation, and says what goes on in it. */
  private async ready(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (this.followed) return
    this.following ??= this.open().finally(() => (this.following = null))
    return this.following
  }

  private async open(): Promise<void> {
    const { host } = this.deps
    const { summary } = this
    if (summary.threadId) {
      this.attach()
      this.look()
    } else await this.create()
    try {
      await this.subscribeTo()
    } catch (err) {
      if (!(err instanceof KimiError) || err.code !== NOT_FOUND) throw err
      const had = this.events.some((e) => e.event.kind === 'assistant_text')
      await this.create()
      await this.subscribeTo()
      if (had) this.note('Kimi’s own record of this conversation is gone, so it doesn’t remember what was said before.', 'warning')
    }
    this.startedAt = this.now()
    this.emit({ kind: 'session', cwd: summary.cwd, model: summary.model ?? '', mode: this.mode, version: host.version })
    this.changed()
    this.tick()
  }

  private async subscribeTo(): Promise<void> {
    await this.deps.host.server.follow(this.summary.threadId!, { frame: (f) => this.onFrame(f), end: (reason) => this.gone(reason) })
    if (this.closing) return this.deps.host.server.leave(this.summary.threadId!)
    this.followed = true
  }

  private async create(): Promise<void> {
    const { summary } = this
    const { server } = this.deps.host
    const [parent, turn] = summary.forkAt?.split('/') ?? []
    const { id } = parent
      ? await server.request<KapSession>('POST', `/sessions/${parent}:fork`, { turn_index: Number(turn), title: summary.title })
      : await server.request<KapSession>('POST', '/sessions', { workspace_root: summary.cwd, title: summary.title, agent_config: { ...(summary.model ? { model: summary.model } : {}), ...(summary.options.effort ? { thinking: summary.options.effort } : {}), ...modeConfig(this.mode) } })
    summary.threadId = id
    delete summary.forkAt
    this.reader = null
    // what a fork begins with is here already
    summary.transcriptSeq = parent ? this.deps.host.written(id) : 0
    this.attach()
    this.changed()
  }

  /** Its settings as they are wanted here. */
  private async configure(): Promise<void> {
    this.look()
    const { summary, reader } = this
    if (!reader) return
    if (summary.model === null && reader.model) this.adopt({ model: reader.model })
    const { effort } = summary.options
    const levels = effort === undefined ? undefined : (await this.deps.host.models().catch(() => [])).find((m) => m.value === summary.model)?.supportedEffortLevels
    const config = {
      ...(summary.model !== null && summary.model !== reader.model ? { model: summary.model } : {}),
      ...(effort && effort !== reader.effort && levels?.includes(effort) ? { thinking: effort } : {}),
      ...(this.mode !== reader.mode ? modeConfig(this.mode) : {}),
    }
    if (Object.keys(config).length === 0) return
    await this.tell('POST', `/sessions/${summary.threadId}/profile`, { agent_config: config })
    this.look()
  }

  private unfollow(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (!this.followed) return
    this.followed = false
    this.startedAt = null
    this.deps.host.server.leave(this.summary.threadId!)
    this.lost()
  }

  private lost(): void {
    this.writing = false
    this.texts.clear()
    this.running.clear()
    this.helpers.clear()
  }

  /** The server ended without having been told to, and all that ran there with it. */
  private gone(reason: string): void {
    this.followed = false
    this.startedAt = null
    this.look()
    for (const e of this.reader?.lost() ?? []) this.heard(e)
    this.lost()
    if (this.summary.state === 'running') this.stopped(`Kimi stopped: ${reason}`)
  }

  private onFrame(f: KapFrame): void {
    if (f.agent_id !== 'main') return
    switch (f.type) {
      case 'item.started':
        if (f.item.type !== 'assistant_message' && f.item.type !== 'reasoning') break
        this.writing = true
        if (f.item.type === 'reasoning') return
        this.texts.add(f.item.item_id)
        if (f.item.text) this.emit({ kind: 'text_delta', messageId: f.item.item_id, text: f.item.text })
        return
      case 'item.delta':
        if (this.texts.has(f.item_id) && f.field === 'text') this.emit({ kind: 'text_delta', messageId: f.item_id, text: f.delta })
        return
      case 'item.ended':
        this.writing = false
        this.texts.delete(f.item.item_id)
        break
      case 'task':
        if (f.parent_tool_call_id && f.status === 'running' && !f.detached) this.running.set(f.parent_tool_call_id, f.task_id)
        else if (f.parent_tool_call_id) this.running.delete(f.parent_tool_call_id)
        break
      case 'notice':
        if (f.message) this.note([f.title, f.message].filter(Boolean).join(': '), f.level === 'error' ? 'warning' : 'info')
        break
    }
    this.look()
    this.passOn()
  }

  // ---- its record ----

  /** Goes on reading where it was, knowing what came before. */
  private attach(): void {
    const { threadId } = this.summary
    if (this.reader || !threadId || this.summary.forkAt) return
    const { records } = this.deps.host
    const file = records.log(threadId)
    const reader = new WireReader(threadId, this.summary.cwd)
    const after = this.summary.transcriptSeq ?? 0
    if (after > 0) for (const l of new LineTail<WireLine>(file, 0).next().slice(0, after)) reader.read(l)
    this.reader = reader
    this.tail = new LineTail(file, after)
  }

  private look(): void {
    if (!this.window) for (const l of this.tail?.next() ?? []) this.onLine(l)
    this.lookAtHelpers()
  }

  private onLine(l: WireLine): void {
    const { reader, summary } = this
    if (!reader) return
    this.still = 0
    const news = reader.read(l)
    summary.transcriptSeq = reader.lines
    // something begins that nobody asked for here: somebody wrote in its window, or what ran in the background is done
    if (reader.turn) this.expecting(false)
    if (reader.turn && summary.state === 'idle') this.setState('running')
    for (const e of news) this.heard(e, l.time)
    this.changed()
  }

  private summarizing = false

  private heard(e: AgentEvent, ts?: number): void {
    const { summary } = this
    switch (e.kind) {
      case 'user':
        return this.onWords(e, ts)
      case 'thinking':
        return summary.showThinking ? this.emit(e, ts) : undefined
      case 'mode':
        return this.adopt({ mode: e.mode as KimiMode })
      case 'model':
        return this.adopt({ model: e.model })
      case 'effort':
        return this.adopt({ effort: e.effort })
      case 'permission_request':
        if (this.pending.has(e.requestId) || this.answered.has(e.requestId)) return
        this.pending.set(e.requestId, { toolName: e.toolName, input: e.input })
        // it asked that before SparkMan was started anew
        return this.isOpen(e.requestId) ? undefined : this.emit(e, ts)
      case 'permission_resolved': {
        if (this.answered.delete(e.requestId)) return
        const shownAs = [...this.askedAs].find(([, own]) => own === e.requestId)?.[0] ?? e.requestId
        this.askedAs.delete(shownAs)
        this.pending.delete(shownAs)
        return this.emit({ ...e, requestId: shownAs, ...(this.window ? { elsewhere: true } : {}) }, ts)
      }
      case 'compacting':
        this.summarizing = e.on
        this.emit(e)
        // one that somebody asked for is all there is to it
        if (!e.on && this.reading && commandIn(this.reading.text)?.name === 'compact') {
          // below what it says about it
          queueMicrotask(() => this.nothingCame())
        }
        return
      case 'notice': {
        this.emit(e, ts)
        const c = e.source === 'goal' && this.reading ? commandIn(this.reading.text) : null
        // one that sets a goal has a turn of its own, and so has going on with one
        if (c?.name !== 'goal' || !GOAL[c.args]) return
        if (c.args !== 'resume') return queueMicrotask(() => this.nothingCame())
        this.reading = null
        return this.reader?.turn ? undefined : this.expecting(true)
      }
      case 'turn_end':
        this.emit(this.stopping && !e.isError ? { ...e, stopped: true } : e, ts)
        this.writing = false
        this.answered.clear()
        return this.rest()
      default:
        this.emit(e, ts)
    }
  }

  /** Somebody wrote something: here or in a window. */
  private onWords(e: Extract<AgentEvent, { kind: 'user' }>, ts?: number): void {
    const same = (m: Message) => m.uuid === e.uuid || (this.window !== null && squeeze(this.inWindow(m)) === squeeze(e.text))
    if (this.reading && (same(this.reading) || commandIn(this.reading.text)?.args === e.text)) {
      this.reading = null
      return
    }
    const mine = this.waiting.find(same)
    if (mine) {
      this.waiting = this.waiting.filter((m) => m !== mine)
      this.emit({ kind: 'queued', on: false, text: mine.said.text })
      return this.emit({ kind: 'user', ...mine.said }, ts)
    }
    if (this.summary.title === 'New session' && e.text) this.summary.title = shortened(asWritten(e.text).split('\n')[0])
    this.emit({ ...e, uuid: e.uuid ?? randomUUID() }, ts)
  }

  /** What the subagents that work ask is in records of their own. */
  private lookAtHelpers(): void {
    const { threadId, transcriptSeq } = this.summary
    const { records } = this.deps.host
    if (!this.reader || !threadId || transcriptSeq === undefined) return
    const working = new Set([...this.reader.tasks].filter(([, t]) => t.agent !== undefined).map(([id]) => id))
    for (const id of working) {
      if (!this.helpers.has(id)) this.helpers.set(id, { tail: new LineTail(records.log(threadId, id), 0), reader: new WireReader(threadId, this.summary.cwd) })
      const h = this.helpers.get(id)!
      for (const l of h.tail.next()) for (const e of h.reader.read(l)) if (e.kind === 'permission_request' && h.reader.asks.has(e.requestId)) this.heard({ ...e, agentId: id }, l.time)
        else if (e.kind === 'permission_resolved') this.heard(e, l.time)
    }
    for (const [id, h] of this.helpers) {
      if (working.has(id)) continue
      this.helpers.delete(id)
      for (const requestId of h.reader.asks.keys()) if (this.pending.delete(requestId)) this.emit({ kind: 'permission_resolved', requestId, behavior: 'deny' })
    }
  }

  private isOpen(requestId: string): boolean {
    return this.events.some(({ event: e }) => e.kind === 'permission_request' && e.requestId === requestId) && !this.events.some(({ event: e }) => e.kind === 'permission_resolved' && e.requestId === requestId)
  }

  /** Looks again and again while somebody could write there. */
  private tick(): void {
    if (this.poll) clearTimeout(this.poll)
    this.poll = null
    if (this.closing || this.window || !this.followed) return
    this.poll = setTimeout(() => {
      this.look()
      if (this.reading && Date.now() - this.readingAt > (this.deps.arriveMs ?? ARRIVE_MS) && !this.reader?.turn && !this.summarizing) this.stopped('Kimi didn’t take the message. Send it again.')
      this.passOn()
      this.tick()
    }, this.deps.pollMs ?? POLL_MS)
    this.poll.unref()
  }

  // ---- turns ----

  /** Gives it what was written while it is at work: it goes on with that in mind. Not in the middle of a sentence, which would cut it off, nor while it asks something; its commands wait until it is done. */
  private passOn(): void {
    if (this.window) return this.typeOn(this.window)
    const [m] = this.waiting
    if (!m || m.passed || !this.followed || !this.reader?.turn || this.reader.calls.size === 0 || this.writing || this.pending.size > 0 || this.stopping || m.text.startsWith('/')) return
    m.passed = true
    this.tell('PUT', this.promptAt(m), { content: contentOf(m), delivery: 'steer' }).catch(() => {
      // it gets it when this turn is over
      m.passed = false
      if (this.summary.state === 'idle') this.rest()
    })
  }

  /** A turn is over: what waited is next. */
  private rest(): void {
    if (this.closing || this.reading || this.reader?.turn || this.summarizing) return
    // it goes on at once with what it was given meanwhile: a window has a queue of its own for that
    if (this.reader?.next || this.waiting.some((m) => m.passed)) return this.expecting(true)
    const m = this.waiting.shift()
    // or by itself, towards its goal
    if (!m && this.reader?.goal?.status === 'active' && !this.stopping) return this.expecting(true)
    if (!m) return this.settle()
    this.emit({ kind: 'queued', on: false, text: m.said.text })
    void this.begin(m)
  }

  /** Another turn is to begin. One that doesn't is given up after a while. */
  private expecting(on: boolean): void {
    if (this.soon) clearTimeout(this.soon)
    this.soon = null
    if (!on) return
    this.soon = setTimeout(() => {
      if (this.closing || this.reader?.turn || this.reading || this.summary.state !== 'running') return
      if (this.reader) this.reader.next = false
      for (const m of this.waiting) m.passed = false
      if (this.waiting.length > 0) this.rest()
      else this.settle()
    }, this.deps.arriveMs ?? ARRIVE_MS)
    this.soon.unref()
  }
  private soon: ReturnType<typeof setTimeout> | null = null

  private settle(): void {
    this.stopping = false
    this.setState('idle')
    if (!this.followed) return
    if (this.idleTimer) clearTimeout(this.idleTimer)
    const timer = setTimeout(() => {
      if (this.idleTimer !== timer || this.summary.state !== 'idle') return
      // what runs in the background would end with it
      if (this.reader?.tasks.size) return this.settle()
      this.unfollow()
    }, this.deps.idleMs ?? IDLE_MS)
    timer.unref()
    this.idleTimer = timer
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
    if (summary.state === 'running') throw new BusyError('Kimi is at work. Open it in tmux when it is done.')
    if (this.reader?.tasks.size) throw new BusyError('Something of it still runs in the background, and would end. Open it in tmux when that is done.')
    await this.ready()
    await this.configure()
    const id = summary.threadId!
    this.openingAt = Date.now()
    this.unfollow()
    for (const until = Date.now() + STOP_MS; records.locked(id) && Date.now() < until; ) await nap(50)
    windows.prepare(id, { model: summary.model, mode: this.mode })
    this.changed()
    return id
  }

  /** The conversation is open in a window: SparkMan takes part there, from where it was. Without one, it catches up with what was said in one. */
  async follow(): Promise<void> {
    const { windows } = this.deps.host
    const { threadId } = this.summary
    if (!threadId || this.closing) return
    if (this.window && windows && !windows.of(threadId)) return this.left()
    if (this.window) return
    this.away = false
    if (windows && !windows.of(threadId)) await windows.look(true)
    if (this.window || this.closing) return
    this.attach()
    if (!windows?.of(threadId)) return this.catchUp()
    if (this.summary.state === 'running' && this.followed) return
    this.unfollow()
    const window: KimiWindow | null = windows.join(threadId, this.reader!.lines, {
      line: (l) => window === this.window && this.onLine(l),
      screen: (s) => window === this.window && this.onScreen(s),
      end: () => window === this.window && this.parted(this.restarting ? 'Kimi starts anew in its window.' : 'Kimi was closed in the terminal. This session goes on here.'),
    })
    if (!window) return
    this.window = window
    this.openingAt = 0
    this.still = 0
    this.startedAt = this.now()
    this.resume()
    this.emit({ kind: 'commands_changed' })
    this.changed()
  }

  /** What it was at and what it asked when SparkMan went away. */
  private resume(): void {
    const { reader } = this
    if (!reader?.turn) return
    this.setState('running')
    for (const { event: e } of this.events) if (e.kind === 'permission_request' && reader.asks.has(e.requestId)) this.pending.set(e.requestId, { toolName: e.toolName, input: e.input })
  }

  /** What was said in a terminal that is gone, or while SparkMan was away. */
  private catchUp(): void {
    if (this.followed || this.window || this.opening || this.away || this.following) return
    const mine = this.reading
    this.look()
    if (this.reader?.turn && this.reading === mine) {
      // nothing works on it any more
      for (const e of [...this.reader.lost(), ...this.reader.close()]) if (e.kind === 'turn_end') this.emit(e)
        else this.heard(e)
      this.reader.next = false
    } else for (const e of this.reader?.lost() ?? []) this.heard(e)
    if (!mine && this.summary.state === 'running') this.rest()
    this.changed()
  }

  /** Somebody goes on with it in a terminal outside tmux: what is said there is added when it comes back. */
  leave(): void {
    if (this.window || this.away || !this.summary.threadId || this.summary.state === 'running') return
    this.away = true
    this.unfollow()
  }

  /** Kimi isn't in its window any more, or has another conversation there. */
  private parted(why: string): void {
    this.window?.close()
    this.window = null
    this.startedAt = null
    // it is read to its end from here on
    this.reader = null
    this.attach()
    const lost = this.reading
    this.note(why)
    this.helpers.clear()
    for (const m of this.waiting) m.passed = false
    this.reading = null
    this.catchUp()
    for (const requestId of [...this.pending.keys()]) {
      this.pending.delete(requestId)
      this.emit({ kind: 'permission_resolved', requestId, behavior: 'deny' })
    }
    this.emit({ kind: 'commands_changed' })
    if (lost) this.stopped('The message didn’t get into this conversation. Send it again.')
    else this.rest()
    this.changed()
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
        if (this.window) this.parted('Another conversation is open in its window by now. This one goes on here.')
      } else if (this.reading) this.stopped(`The message didn’t get into the conversation. Look at ${this.window?.name ?? 'its window'}.`)
    } finally {
      this.leaving = false
    }
  }

  /** Types a message into its window. */
  private async write(m: Message): Promise<void> {
    const c = commandIn(m.text)
    if (c && !/^\/[\w.-]+\//.test(m.text) && !(await this.deps.host.commands()).some((k) => k.name === c.name)) throw new BusyError(`/${c.name} can only be used in ${this.window!.name}.`)
    if (m.text === '/goal') {
      // there it is only on the screen
      this.sayGoal()
      return this.nothingCame()
    }
    await this.window!.send(this.inWindow(m))
    this.readingAt = Date.now()
  }

  /** Something stands there that nobody can place, so it doesn't go on: a list somebody opened, or something it wants to know first. */
  private onOdd(s: KimiScreen, working: boolean): void {
    const asks = this.reader?.asks.size || [...this.helpers.values()].some((h) => h.reader.asks.size > 0)
    const odd = this.summary.state === 'running' && !working && (s.kind === 'other' || (s.kind === 'ask' && !asks))
    if (!odd) this.oddFor = 0
    if (this.odd && (!odd || this.odd.on !== s.id)) {
      this.pending.delete(this.odd.requestId)
      this.emit({ kind: 'permission_resolved', requestId: this.odd.requestId, behavior: 'allow', elsewhere: true })
      this.odd = null
    }
    if (!odd || this.odd || ++this.oddFor < STILL) return
    const requestId = randomUUID()
    this.odd = { requestId, on: s.id }
    const input = { text: [s.text, ...(s.kind === 'ask' ? s.options.map((o) => `${o.key}. ${o.label}`) : [])].join('\n'), description: s.kind === 'ask' ? s.text.split('\n')[0] : 'something in its window' }
    this.pending.set(requestId, { toolName: ON_SCREEN, input })
    this.emit({ kind: 'permission_request', requestId, toolUseId: requestId, toolName: ON_SCREEN, input, onlyThere: true })
  }
  private odd: { requestId: string; on: string } | null = null
  private oddFor = 0

  /** A command that is done without a turn. */
  private nothingCame(): void {
    if (!this.reading) return
    this.reading = null
    this.emit({ kind: 'turn_end', costUsd: 0, durationMs: Math.max(0, Date.now() - this.readingAt), isError: false, numTurns: 0, tokens: this.reader?.tokens ?? 0 })
    this.rest()
  }

  /** As its window gets it: a picture by its path, which it looks at itself. */
  private inWindow(m: Message): string {
    const pictures = (m.said.pictures ?? []).flatMap((p) => (this.deps.filesDir ? [path.join(this.deps.filesDir, p)] : []))
    // it has a word of its own for that
    const text = m.text === '/goal clear' ? '/goal cancel' : m.text
    return [text, ...pictures].filter(Boolean).join('\n')
  }

  /** What was written while it is at work: its window has a queue of its own for that. Its commands wait until it is done. */
  private typeOn(window: KimiWindow): void {
    if (!this.reader?.turn || this.stopping || this.summarizing || this.pending.size > 0 || this.reading) return
    for (const m of this.waiting) {
      if (m.passed) continue
      if (m.text.startsWith('/')) return
      m.passed = true
      window.send(this.inWindow(m)).catch(() => {
        // it goes there when it can, at the end of the turn at the latest
        m.passed = false
      })
    }
  }

  private onScreen(s: KimiScreen): void {
    this.lookAtHelpers()
    const working = s.kind !== 'ask' && s.working
    this.onOdd(s, working)
    if (this.reading) {
      if (Date.now() - this.readingAt <= (this.deps.arriveMs ?? ARRIVE_MS)) return
      const { name, args } = commandIn(this.reading.text) ?? { name: '', args: '' }
      // some commands leave nothing in the conversation
      if (!isBuiltin(name)) return void this.left()
      if (name === 'goal' && args && !['pause', 'resume', 'clear'].includes(args)) return void this.left()
    }
    const { turn } = this.reader ?? { turn: null }
    if (working || s.kind === 'ask') {
      this.still = 0
      if (working) this.passOn()
      return
    }
    if (this.reading && !turn && !this.summarizing && s.kind === 'box') return this.nothingCame()
    // its record says that it works, and its window doesn't
    if (turn && s.kind === 'box' && ++this.still >= STILL) return this.stopped()
    if (!turn && this.summary.state === 'running' && s.kind === 'box' && ++this.still >= STILL) {
      for (const m of this.waiting) m.passed = false
      if (this.reader) this.reader.next = false
      this.rest()
    }
  }

  // ---- plumbing ----

  /** How it is set, by whoever set it. */
  private adopt({ mode, model, effort }: { mode?: KimiMode; model?: string; effort?: Effort }): void {
    const { summary } = this
    if (mode !== undefined && mode !== summary.mode) {
      summary.mode = mode
      this.emit({ kind: 'mode', mode })
    }
    if (model !== undefined && model !== summary.model) {
      summary.model = model
      this.emit({ kind: 'model', model })
    }
    if (effort !== undefined && effort !== summary.options.effort) {
      summary.options = { ...summary.options, effort }
      this.emit({ kind: 'effort', effort })
    }
    this.changed()
  }

  private note(text: string, level: 'info' | 'warning' = 'info'): void {
    this.emit({ kind: 'notice', level, source: 'kimi', text })
  }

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

  /** `ts`: when Kimi wrote it down, which can be a while ago */
  private emit(event: AgentEvent, ts?: number): void {
    const live = isLiveOnly(event)
    const env: EventEnvelope = { seq: live ? this.seq : ++this.seq, ts: ts ?? this.now(), event }
    if (!live && !this.closing) {
      this.events.push(env)
      this.deps.persist(this.id, env)
      this.summary.updatedAt = Math.max(this.summary.updatedAt, env.ts)
    }
    for (const fn of this.listeners.keys()) fn(env)
  }
}

const GOAL: Record<string, string | undefined> = { pause: 'pause', resume: 'resume', clear: 'cancel' }

const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const modeConfig = (mode: KimiMode) => (mode === 'plan' ? { plan_mode: true } : { plan_mode: false, permission_mode: mode })

const contentOf = (m: Message) => [...(m.text ? [{ type: 'text', text: m.text }] : []), ...m.images.map((i) => ({ type: 'image', source: { kind: 'base64', media_type: i.mediaType, data: i.data } }))]

/** What is in its context, by Kimi's names of it. */
const GROUPS: Record<string, { name: string; color: string }> = {
  system: { name: 'System prompt', color: 'blue' },
  definition: { name: 'Tools', color: 'cyan' },
  user: { name: 'Your messages', color: 'green' },
  assistant: { name: 'Its answers', color: 'purple' },
  tool: { name: 'What tools gave back', color: 'orange' },
  reminder: { name: 'Reminders', color: 'gray' },
}
