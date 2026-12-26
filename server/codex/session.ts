import { withFiles, type SavedFile } from '../host-sessions/files.ts'
import { randomUUID } from 'node:crypto'
import {
  EFFORTS,
  isCodexMode,
  isLiveOnly,
  type AgentEvent,
  type Capabilities,
  type CodexMode,
  type ContextUsage,
  type Effort,
  type EventEnvelope,
  type HostMode,
  type ImageAttachment,
  type McpActionBody,
  type McpServerInfo,
  type PermissionDecisionBody,
  type PlanUsage,
  type PluginActionBody,
  type PluginInfo,
  type RewindResult,
  type SessionState,
  type SessionSummary,
} from '../../src/host-sessions/protocol.ts'
import { UnsupportedError, type HostSession, type SessionHooks } from '../host-sessions/host-session.ts'
import { commandIn, GOAL_WORDS, goalNews, goalSummary, isBuiltin, NO_GOAL } from './commands.ts'
import type { CodexHost, ThreadListener } from './host.ts'
import { toCapabilities, toContextUsage, toMcpServers, toPlanUsage, toPlugins } from './info.ts'
import { normalizeCodex, type CodexNormalizeContext } from './normalize.ts'
import type { Account, AskForApproval, ListedItem, McpServerStatus, Model, PluginMarketplaceEntry, RateLimitSnapshot, SandboxMode, SandboxPolicy, SkillMetadata, ThreadGoal, ThreadItem, ThreadResumeResponse, ThreadSettings, ThreadStartResponse, ThreadTokenUsage, Turn, UserInput, UserInputQuestion } from './types.ts'

export interface CodexSessionDeps extends SessionHooks {
  host: CodexHost
  /** offer `full-access` (opt-in per host, like Claude's bypass mode) */
  allowBypass?: boolean
  model?: string
  /** the tmux session it is open in as well */
  window?: () => string | undefined
  /** shared: how long an idle one that nobody looks at is still followed */
  restMs?: number
}

interface Message {
  text: string
  images: ImageAttachment[]
  uuid: string
  /** not for the model: a request of its own */
  command?: { name: 'compact' | 'review'; args: string }
}

interface Pending {
  /** what `serverRequest/resolved` calls it */
  rpcId: number | string
  kind: 'command' | 'fileChange' | 'userInput'
  resolve: (r: unknown) => void
  questions?: UserInputQuestion[]
}

/** How each SparkMan Codex mode maps onto Codex's sandbox + approval policy. */
export const MODE_POLICY: Record<CodexMode, { sandbox: SandboxMode; approval: AskForApproval; policy: SandboxPolicy }> = {
  'read-only': { sandbox: 'read-only', approval: 'on-request', policy: { type: 'readOnly', networkAccess: false } },
  auto: { sandbox: 'workspace-write', approval: 'on-request', policy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } },
  untrusted: { sandbox: 'workspace-write', approval: 'untrusted', policy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } },
  'full-access': { sandbox: 'danger-full-access', approval: 'never', policy: { type: 'dangerFullAccess' } },
}

const modeOf = ({ approvalPolicy, sandboxPolicy }: Pick<ThreadSettings, 'approvalPolicy' | 'sandboxPolicy'>): CodexMode | undefined =>
  (Object.keys(MODE_POLICY) as CodexMode[]).find((m) => MODE_POLICY[m].approval === approvalPolicy && MODE_POLICY[m].policy.type === sandboxPolicy.type)

/** What an item is called in what is kept here: a message by the name its sender gave it. */
const nameOf = (item: ThreadItem): string => (item.type === 'userMessage' && 'clientId' in item && item.clientId ? item.clientId : item.id)

/** What was said and done, not what this program notes down beside it. */
const SAID = new Set<AgentEvent['kind']>(['user', 'assistant_text', 'thinking', 'tool_use', 'tool_result', 'permission_request', 'permission_resolved', 'turn_end'])
/** Something can be on its way while the connection ends. */
const SLACK_MS = 2000
const REST_MS = 10 * 60_000

/** A Codex thread on the host, driven through the shared app-server, speaking SparkMan's event protocol. */
export class CodexSession implements HostSession, ThreadListener {
  readonly summary: SessionSummary
  private readonly deps: CodexSessionDeps
  private readonly events: EventEnvelope[]
  private seq: number
  private listeners = new Set<(env: EventEnvelope) => void>()
  private pending = new Map<string, Pending>()
  /** messages waiting for the current turn to finish (Codex runs one turn at a time) */
  private queue: Message[] = []
  private turnId: string | null = null
  private turnStarting = false
  /** a review asked for here: Codex puts its own message at the start of it */
  private reviewing = false
  /** as last told */
  private goal: ThreadGoal | null = null
  /** serialises thread start and turn start */
  private ops: Promise<unknown> = Promise.resolve()
  private ctx: CodexNormalizeContext = { items: new Map(), started: new Set(), planToolUseId: null, turnTokens: 0 }
  private tokenUsage: ThreadTokenUsage | null = null
  private closing = false
  /** shared: the names of the items that are all in `events` */
  private readonly done = new Set<string>()
  /** shared: what was asked before the connection was gone, by its item; it is asked again if nobody has answered */
  private readonly unanswered = new Map<string, string>()
  /** shared: on the way to following the thread; what comes meanwhile waits in `held` */
  private joining: Promise<void> | null = null
  private held: [string, Record<string, unknown>][] | null = null
  private restTimer: NodeJS.Timeout | null = null

  constructor(summary: SessionSummary, events: EventEnvelope[], deps: CodexSessionDeps) {
    this.summary = summary
    this.events = events
    this.deps = deps
    this.seq = events.at(-1)?.seq ?? 0
    if (!isCodexMode(summary.mode) || (summary.mode === 'full-access' && deps.allowBypass !== true)) summary.mode = 'auto'
    if (deps.host.shared) for (const { event } of events) this.note(event)
  }

  private get shared(): boolean {
    return this.deps.host.shared
  }

  get id(): string {
    return this.summary.id
  }

  private get mode(): CodexMode {
    return isCodexMode(this.summary.mode) ? this.summary.mode : 'auto'
  }

  subscribe(fn: (env: EventEnvelope) => void): () => void {
    this.listeners.add(fn)
    const { threadId } = this.summary
    // what is chosen in its window shows here, too
    if (this.shared && threadId && !this.deps.host.isLoaded(threadId) && this.deps.window?.()) this.follow().catch(() => undefined)
    return () => {
      this.listeners.delete(fn)
      this.rest()
    }
  }

  eventsAfter(after: number): EventEnvelope[] {
    return this.events.filter((e) => e.seq > after)
  }

  allEvents(): EventEnvelope[] {
    return [...this.events]
  }

  get activity(): HostSession['activity'] {
    return { asks: this.pending.size > 0, since: null, tasks: 0 }
  }

  async release(): Promise<void> {
    throw new UnsupportedError('Moving a session to a terminal')
  }

  send(text: string, images: ImageAttachment[] = [], saved: { pictures: string[]; files: SavedFile[] } = { pictures: [], files: [] }): void {
    const trimmed = text.trim()
    const { pictures, files } = saved
    if (!trimmed && images.length + files.length === 0) throw new Error('Message is empty')
    const typed = commandIn(trimmed)
    const command = typed && isBuiltin(typed.name) ? { name: typed.name, args: withFiles(typed.args, files) } : null
    if (command?.name === 'goal') this.entitle(GOAL_WORDS.has(typed!.args.toLowerCase()) ? undefined : typed!.args)
    else if (command?.name !== 'compact') this.entitle(trimmed || files[0]?.name)
    const uuid = randomUUID()
    this.emit({ kind: 'user', text: trimmed, uuid, ...(images.length ? { images: images.length } : {}), ...(pictures.length ? { pictures } : {}), ...(files.length ? { files: files.map(({ name, size }) => ({ name, size })) } : {}) })
    if (command && images.length) this.say(`Pictures can’t go along with /${command.name}, so Codex didn’t get ${images.length === 1 ? 'this one' : 'these'}.`, 'warning')
    if (command?.name === 'goal') {
      this.serial(() => this.setGoal(command.args)).catch((err: unknown) => this.emit({ kind: 'error', message: err instanceof Error ? err.message : String(err) }))
      return
    }
    if (command?.name === 'compact' && !this.events.some((e) => e.event.kind === 'assistant_text')) return this.say('There is nothing to summarize yet.')
    this.queue.push({ text: withFiles(trimmed, files), images, uuid, ...(command ? { command: { name: command.name as 'compact' | 'review', args: command.args } } : {}) })
    this.setState('running')
    this.pumpQueue()
  }

  private say(text: string, level: 'info' | 'warning' = 'info'): void {
    this.emit({ kind: 'notice', level, source: 'codex', text })
  }

  /** `/goal`: at once, also while Codex is at work. What comes of it is told by `thread/goal/updated`. */
  private async setGoal(args: string): Promise<void> {
    const { host } = this.deps
    const word = args.toLowerCase()
    if (!GOAL_WORDS.has(word)) {
      const threadId = await this.ensureThread()
      await this.settle(threadId)
      await host.request('thread/goal/set', { threadId, objective: args, status: 'active', origin: 'user' })
      return
    }
    const threadId = this.summary.threadId ? await this.ensureThread() : null
    const goal = threadId ? (await host.request<{ goal: ThreadGoal | null }>('thread/goal/get', { threadId })).goal : null
    if (!threadId || !goal) return this.say(NO_GOAL)
    if (!args) return this.say(goalSummary(goal))
    this.goal ??= goal
    if (word === 'clear') await host.request('thread/goal/clear', { threadId })
    else {
      if (word === 'resume') await this.settle(threadId)
      await host.request('thread/goal/set', { threadId, status: word === 'pause' ? 'paused' : 'active', origin: 'user' })
    }
  }

  /** What Codex starts by itself goes by the thread's settings, not by those that come with a message. */
  private async settle(threadId: string): Promise<void> {
    const { approval, policy } = MODE_POLICY[this.mode]
    const { model, options } = this.summary
    await this.deps.host.request('thread/settings/update', { threadId, approvalPolicy: approval, sandboxPolicy: policy, ...(model ? { model } : {}), ...(options.effort ? { effort: options.effort } : {}) })
  }

  private entitle(title: string | undefined): void {
    if (this.summary.title !== 'New session' || !title) return
    this.summary.title = title.length > 60 ? `${title.slice(0, 57)}…` : title
    this.renamed()
  }

  decide(requestId: string, body: PermissionDecisionBody): boolean {
    const p = this.pending.get(requestId)
    if (!p) return false
    this.pending.delete(requestId)
    this.emit({ kind: 'permission_resolved', requestId, behavior: body.behavior })
    if (p.kind === 'userInput') {
      const given = (body.behavior === 'allow' ? (body.updatedInput?.answers as Record<string, string> | undefined) : undefined) ?? {}
      const answers: Record<string, { answers: string[] }> = {}
      for (const q of p.questions ?? []) {
        const a = given[q.question]
        if (a) answers[q.id] = { answers: a.split(', ').filter(Boolean) }
      }
      p.resolve({ answers })
    } else {
      p.resolve({ decision: body.behavior === 'allow' ? (body.forSession ? 'acceptForSession' : 'accept') : 'decline' })
    }
    return true
  }

  async setMode(mode: HostMode): Promise<void> {
    if (!isCodexMode(mode)) throw new Error(`Unknown Codex mode: ${mode}`)
    if (mode === 'full-access' && this.deps.allowBypass !== true) throw new Error('Full access is disabled on this host')
    await this.tell({ approvalPolicy: MODE_POLICY[mode].approval, sandboxPolicy: MODE_POLICY[mode].policy })
    // applies from the next turn (Codex takes sandbox and approval policy per turn)
    if (this.summary.mode === mode) return
    this.summary.mode = mode
    this.emit({ kind: 'mode', mode })
    this.changed()
  }

  async setProfile(): Promise<void> {
    throw new UnsupportedError('Choosing a profile')
  }

  async setModel(model: string): Promise<void> {
    await this.tell({ model })
    if (this.summary.model === model) return
    this.summary.model = model
    this.emit({ kind: 'model', model })
    this.changed()
  }

  async setEffort(effort: Effort): Promise<void> {
    await this.tell({ effort })
    if (this.summary.options.effort === effort) return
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
    // queued messages are dropped too: Stop means stop
    if (this.queue.length) this.emit({ kind: 'notice', level: 'info', source: 'codex', text: `Dropped ${this.queue.length} queued message${this.queue.length === 1 ? '' : 's'}.` })
    this.queue = []
    this.denyAllPending()
    const threadId = this.summary.threadId
    if (threadId && this.turnId) {
      await this.deps.host.request('turn/interrupt', { threadId, turnId: this.turnId })
      // otherwise Codex goes on with it after the next message
      const { goal } = await this.deps.host.request<{ goal: ThreadGoal | null }>('thread/goal/get', { threadId }).catch(() => ({ goal: null }))
      if (goal?.status === 'active') await this.deps.host.request('thread/goal/set', { threadId, status: 'paused', origin: 'user' })
    }
    else if (!this.turnStarting) this.setState('idle')
  }

  async capabilities(): Promise<Capabilities> {
    const [models, account, skills] = await Promise.all([
      this.deps.host.request<{ data: Model[] }>('model/list', {}),
      this.deps.host.request<{ account: Account | null }>('account/read', {}).catch(() => ({ account: null })),
      this.listSkills(false).catch(() => [] as SkillMetadata[]),
    ])
    return toCapabilities(models.data, account.account, skills)
  }

  async mcpServers(): Promise<McpServerInfo[]> {
    const r = await this.deps.host.request<{ data: McpServerStatus[] }>('mcpServerStatus/list', { detail: 'toolsAndAuthOnly', ...(this.summary.threadId ? { threadId: this.summary.threadId } : {}) })
    return toMcpServers(r.data)
  }

  async mcpAction(_name: string, action: McpActionBody['action']): Promise<void> {
    if (action !== 'reconnect') throw new UnsupportedError('Turning MCP servers on and off')
    await this.deps.host.request('config/mcpServer/reload', {})
  }

  async context(): Promise<ContextUsage> {
    return toContextUsage(this.tokenUsage, this.summary.model ?? 'codex')
  }

  async planUsage(): Promise<PlanUsage> {
    try {
      const r = await this.deps.host.request<{ rateLimits: RateLimitSnapshot }>('account/rateLimits/read', {})
      return toPlanUsage(r.rateLimits)
    } catch {
      return { available: false, subscriptionType: null, windows: [] }
    }
  }

  async reloadSkills(): Promise<string[]> {
    return (await this.listSkills(true)).map((s) => s.name)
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
    const r = await this.deps.host.request<{ marketplaces: PluginMarketplaceEntry[] }>('plugin/list', {})
    return toPlugins(r.marketplaces)
  }

  async pluginAction(id: string, action: PluginActionBody['action']): Promise<void> {
    if (action === 'uninstall') {
      await this.deps.host.request('plugin/uninstall', { pluginId: id })
      return
    }
    const { marketplaces } = await this.deps.host.request<{ marketplaces: PluginMarketplaceEntry[] }>('plugin/list', {})
    const market = marketplaces.find((m) => m.plugins.some((p) => p.id === id))
    const plugin = market?.plugins.find((p) => p.id === id)
    if (!market || !plugin) throw new Error(`Unknown plugin: ${id}`)
    await this.deps.host.request('plugin/install', { pluginName: plugin.name, ...(market.path ? { marketplacePath: market.path } : { remoteMarketplaceName: market.name }) })
  }

  async share(): Promise<string> {
    if (!this.shared) throw new UnsupportedError('Opening a session in tmux')
    const id = await this.serial(() => this.ensureThread())
    // one that nothing was said in is only kept, and so found by a window, once it has a name
    await this.deps.host.request('thread/name/set', { threadId: id, name: this.summary.title })
    return id
  }

  renamed(): void {
    const { threadId, title } = this.summary
    if (this.shared && threadId && this.deps.host.isLoaded(threadId)) this.deps.host.request('thread/name/set', { threadId, name: title }).catch(() => undefined)
  }

  /** Shared: go along with what happens in the thread, whoever does it. */
  async follow(): Promise<void> {
    if (this.shared && this.summary.threadId) await this.serial(() => this.ensureThread())
  }

  onGone(): void {
    // it is asked again once the connection is back
    this.pending.clear()
  }

  onBack(): void {
    this.serial(() => this.ensureThread()).catch((err: unknown) => this.emit({ kind: 'error', message: err instanceof Error ? err.message : String(err) }))
  }

  close(): void {
    this.closing = true
    if (this.restTimer) clearTimeout(this.restTimer)
    // what a service asks can still be answered in a window, or here after a restart
    if (!this.shared) this.denyAllPending()
    if (this.summary.threadId) this.deps.host.detach(this.summary.threadId)
  }

  // ---- app-server traffic for this thread ----

  onNotification(method: string, params: Record<string, unknown>): void {
    if (this.held && method !== 'thread/tokenUsage/updated') return void this.held.push([method, params])
    if (this.shared && this.byOthers(method, params)) return
    if (method === 'thread/tokenUsage/updated') {
      this.tokenUsage = params.tokenUsage as ThreadTokenUsage
      this.ctx.turnTokens = this.tokenUsage.total.totalTokens
    }
    if (method === 'turn/started') {
      this.turnId = (params.turn as Turn).id
      this.turnStarting = false
      this.setState('running')
    }
    if (method === 'thread/goal/updated') {
      const goal = params.goal as ThreadGoal
      const news = goalNews(goal, this.goal)
      this.goal = goal
      if (news) this.emit(news)
    }
    if (method === 'thread/goal/cleared') {
      this.goal = null
      this.emit({ kind: 'notice', level: 'info', source: 'goal', text: 'The goal is dropped.' })
    }
    for (const ev of normalizeCodex(method, params, this.ctx)) this.emit(ev)
    if (method === 'turn/completed') {
      this.reviewing = false
      this.turnId = null
      this.denyAllPending()
      this.forget()
      if (this.queue.length) this.pumpQueue()
      else this.setState('idle')
      this.rest()
    }
  }

  /** Shared: what a window in a terminal does, or what is known already. True when there is nothing more to do about it. */
  private byOthers(method: string, params: Record<string, unknown>): boolean {
    if (method === 'item/started' || method === 'item/completed') {
      const item = params.item as ThreadItem
      if (this.done.has(nameOf(item)) || (method === 'item/started' && this.ctx.started.has(item.id))) return true
      if (item.type !== 'userMessage') return false
      if (this.reviewing && !('clientId' in item && item.clientId)) this.done.add(item.id)
      else if (method === 'item/completed') this.emitMessage(item)
      return true
    }
    if (method === 'thread/settings/updated') this.adopt(params.threadSettings as ThreadSettings)
    else if (method === 'thread/name/updated') {
      const title = typeof params.threadName === 'string' ? params.threadName.trim() : ''
      if (title && title !== this.summary.title) {
        this.summary.title = title
        this.changed()
      }
    } else if (method === 'serverRequest/resolved') {
      const answered = [...this.pending].find(([, p]) => p.rpcId === params.requestId)
      if (answered) {
        this.pending.delete(answered[0])
        this.emit({ kind: 'permission_resolved', requestId: answered[0], behavior: 'allow', elsewhere: true })
      }
    } else return false
    return true
  }

  /** A message from somewhere else than this page. */
  private emitMessage(item: ThreadItem, ts?: number): void {
    const content = ('content' in item && Array.isArray(item.content) ? item.content : []) as { type: string; text?: string }[]
    const text = content.flatMap((c) => (c.type === 'text' && c.text ? [c.text] : [])).join('\n').trim()
    const images = content.filter((c) => /image/i.test(c.type)).length
    this.entitle(text)
    if (text || images) this.emit({ kind: 'user', text, uuid: nameOf(item), ...(images ? { images } : {}) }, ts)
  }

  /** What the thread goes on with now, wherever that was chosen. */
  private adopt(s: ThreadSettings): void {
    const { summary } = this
    const mode = modeOf(s)
    if (mode === 'full-access' && this.deps.allowBypass !== true) {
      if (summary.mode !== mode) this.emit({ kind: 'notice', level: 'warning', source: 'codex', text: 'Full access was chosen in the terminal. SparkMan isn’t set up to allow it, so a message from this page puts the session back into the mode shown here.' })
    } else if (mode && mode !== summary.mode) {
      summary.mode = mode
      this.emit({ kind: 'mode', mode })
    }
    if (s.model && s.model !== summary.model) {
      summary.model = s.model
      this.emit({ kind: 'model', model: s.model })
    }
    const effort = EFFORTS.find((e) => e === s.effort)
    if (effort && effort !== summary.options.effort) {
      summary.options = { ...summary.options, effort }
      this.emit({ kind: 'effort', effort })
    }
    this.changed()
  }

  /** Shared: a window that is open shows it at once, not only with the next message from here. */
  private async tell(settings: Record<string, unknown>): Promise<void> {
    if (!this.shared || !this.summary.threadId) return
    const threadId = await this.serial(() => this.ensureThread())
    await this.deps.host.request('thread/settings/update', { threadId, ...settings })
  }

  /** What was asked and isn't open any more: somebody else has answered it, or it is over. */
  private forget(): void {
    for (const requestId of this.unanswered.values()) this.emit({ kind: 'permission_resolved', requestId, behavior: 'allow', elsewhere: true })
    this.unanswered.clear()
  }

  /** Shared: one that is idle and that nobody looks at isn't followed for good, so that the service can put it away. It is again as soon as somebody uses it. */
  private rest(): void {
    if (this.restTimer) clearTimeout(this.restTimer)
    if (!this.shared || this.closing) return
    this.restTimer = setTimeout(() => {
      const { threadId, state } = this.summary
      if (!threadId || state === 'running' || this.listeners.size > 0 || this.pending.size > 0 || !this.deps.host.isLoaded(threadId)) return
      this.deps.host.detach(threadId)
      this.deps.host.request('thread/unsubscribe', { threadId }).catch(() => undefined)
    }, this.deps.restMs ?? REST_MS)
    this.restTimer.unref()
  }

  async onServerRequest(method: string, params: Record<string, unknown>, rpcId: number | string = ''): Promise<unknown> {
    // first what led to it
    await this.joining?.catch(() => undefined)
    const itemId = String(params.itemId ?? randomUUID())
    const before = this.unanswered.get(itemId)
    this.unanswered.delete(itemId)
    const requestId = before ?? randomUUID()
    /** it is on the page already when it was asked before the connection was gone */
    const ask = (event: AgentEvent) => {
      if (before === undefined) this.emit(event)
    }
    const reason = typeof params.reason === 'string' ? params.reason : undefined
    return new Promise((resolve) => {
      if (method === 'item/commandExecution/requestApproval') {
        this.pending.set(requestId, { rpcId, kind: 'command', resolve })
        const input = { command: params.command ?? this.commandFor(itemId), ...(params.cwd ? { cwd: params.cwd } : {}) }
        ask({ kind: 'permission_request', requestId, toolUseId: itemId, toolName: 'Shell', input, ...(reason ? { reason } : {}) })
      } else if (method === 'item/fileChange/requestApproval') {
        this.pending.set(requestId, { rpcId, kind: 'fileChange', resolve })
        const item = this.ctx.items.get(itemId)
        const changes = item && item.type === 'fileChange' && 'changes' in item ? item.changes : []
        ask({ kind: 'permission_request', requestId, toolUseId: itemId, toolName: 'ApplyPatch', input: { changes, ...(params.grantRoot ? { grantRoot: params.grantRoot } : {}) }, ...(reason ? { reason } : {}) })
      } else if (method === 'item/tool/requestUserInput') {
        const questions = (params.questions as UserInputQuestion[]) ?? []
        this.pending.set(requestId, { rpcId, kind: 'userInput', resolve, questions })
        const input = { questions: questions.map((q) => ({ question: q.question, header: q.header, multiSelect: false, options: q.options ?? [] })) }
        ask({ kind: 'permission_request', requestId, toolUseId: itemId, toolName: 'AskUserQuestion', input })
      } else {
        const window = this.deps.window?.()
        if (window) {
          this.emit({ kind: 'notice', level: 'warning', source: 'codex', text: `Codex asks for something that can’t be answered on this page (${method}). Answer it in tmux ${window}.` })
          return
        }
        // permission-profile and MCP elicitation requests aren't supported from the browser yet
        this.emit({ kind: 'notice', level: 'warning', source: 'codex', text: `Codex asked for ${method}, which SparkMan can’t answer yet — declined.` })
        resolve(method === 'mcpServer/elicitation/request' ? { action: 'decline' } : { decision: 'decline' })
      }
    })
  }

  private commandFor(itemId: string): string {
    const item = this.ctx.items.get(itemId)
    return item && item.type === 'commandExecution' && 'command' in item ? item.command : ''
  }

  // ---- turn plumbing ----

  /** One after the other: what starts or joins the thread. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.ops.then(fn, fn)
    this.ops = run.catch(() => undefined)
    return run
  }

  private pumpQueue(): void {
    if (this.turnId || this.turnStarting || this.queue.length === 0) return
    const next = this.queue.shift()!
    this.turnStarting = true
    this.serial(() => this.startTurn(next)).catch((err: unknown) => {
      this.turnStarting = false
      this.reviewing = false
      if (!this.closing) this.emit({ kind: 'error', message: err instanceof Error ? err.message : String(err) })
      if (this.queue.length) this.pumpQueue()
      else this.setState('idle')
    })
  }

  private async ensureThread(): Promise<string> {
    const { host } = this.deps
    const policy = MODE_POLICY[this.mode]
    const threadId = this.summary.threadId
    if (threadId && host.isLoaded(threadId)) return threadId
    if (threadId && host.shared) {
      this.joining = this.join(threadId)
      await this.joining.finally(() => (this.joining = null))
      return threadId
    }
    const base = { cwd: this.summary.cwd, approvalPolicy: policy.approval, sandbox: policy.sandbox }
    const res = threadId
      ? await host.request<ThreadStartResponse>('thread/resume', { threadId, ...base })
      : await host.request<ThreadStartResponse>('thread/start', { ...base, ...(this.summary.model ?? this.deps.model ? { model: this.summary.model ?? this.deps.model } : {}) })
    const id = res.thread.id
    host.attach(id, this)
    if (this.summary.threadId !== id) {
      this.summary.threadId = id
      this.changed()
    }
    this.summary.model = this.summary.model ?? res.model
    this.emit({ kind: 'session', cwd: res.cwd ?? this.summary.cwd, model: res.model, mode: this.mode, version: host.version })
    return id
  }

  /** Shared: follow the thread from now on, after what happened in it without us. */
  private async join(threadId: string): Promise<void> {
    const { host } = this.deps
    const policy = MODE_POLICY[this.mode]
    const { data: loaded } = await host.request<{ data: string[] }>('thread/loaded/list', {})
    const inUse = loaded.includes(threadId)
    this.held = []
    host.attach(threadId, this)
    try {
      // one in use keeps what was chosen there; any other goes on with what is chosen here
      const res = await host.request<ThreadResumeResponse>('thread/resume', {
        threadId,
        excludeTurns: true,
        ...(inUse ? {} : { cwd: this.summary.cwd, approvalPolicy: policy.approval, sandbox: policy.sandbox, ...(this.summary.model ? { model: this.summary.model } : {}) }),
      })
      let turns: Turn[] = []
      try {
        turns = (await host.request<{ data: Turn[] }>('thread/turns/list', { threadId, limit: 50, sortDirection: 'desc' })).data
        await this.makeUp(threadId, turns)
      } catch (err) {
        // it can go on without
        this.emit({ kind: 'notice', level: 'warning', source: 'codex', text: `What was said in this session elsewhere couldn’t be read: ${err instanceof Error ? err.message : String(err)}` })
      }
      if (inUse) this.adopt({ model: res.model, approvalPolicy: res.approvalPolicy, sandboxPolicy: res.sandbox, effort: res.reasoningEffort })
      const { status } = res.thread
      const active = status?.type === 'active' ? status : null
      // what was asked before and isn't any more
      if (!active?.activeFlags.length) this.forget()
      const now = active ? turns.find((t) => t.status === 'inProgress') : undefined
      this.turnId = now?.id ?? null
      if (active) this.setState('running')
      else if (!this.turnStarting && this.queue.length === 0) {
        if (!inUse && this.summary.state === 'running') this.emit({ kind: 'error', message: 'Codex’s service ended while this was at work. Send a message to go on.' })
        this.setState('idle')
      }
    } catch (err) {
      host.detach(threadId)
      throw err
    } finally {
      const held = this.held
      this.held = null
      for (const [method, params] of held) this.onNotification(method, params)
      this.rest()
    }
  }

  /** Adds what the thread has and we don't. */
  private async makeUp(threadId: string, turns: Turn[]): Promise<void> {
    const kept = this.events.findLast((e) => SAID.has(e.event.kind))
    // nothing was said here yet: then it is all new
    const after = (kept?.ts ?? 0) - SLACK_MS
    const fresh: ListedItem[] = []
    for (let cursor: string | null = null, pages = 0; pages < 20; pages++) {
      const page: { data: ListedItem[]; nextCursor: string | null } = await this.deps.host.request('thread/items/list', { threadId, limit: 100, sortDirection: 'desc', ...(cursor ? { cursor } : {}) })
      const late = page.data.filter((i) => (i.completedAtMs ?? i.startedAtMs ?? 0) > after)
  fresh.push(...late.filter((i) => !this.done.has(nameOf(i.item)) && (i.completedAtMs || !this.ctx.started.has(i.item.id))))
      cursor = page.nextCursor
      if (!cursor || late.length < page.data.length) break
    }
    fresh.reverse()
    const end = (turnId: string | undefined) => {
      const turn = turns.find((t) => t.id === turnId)
      if (!turn || turn.status === 'inProgress') return
      for (const ev of normalizeCodex('turn/completed', { turn }, this.ctx)) this.emit(ev, turn.completedAt ? turn.completedAt * 1000 : undefined)
    }
    fresh.forEach(({ turnId, item, startedAtMs, completedAtMs }, i) => {
      const ts = completedAtMs ?? startedAtMs ?? undefined
      if (item.type === 'userMessage') this.emitMessage(item, ts)
      else for (const ev of normalizeCodex(completedAtMs ? 'item/completed' : 'item/started', { item }, this.ctx)) this.emit(ev, ts)
      if (fresh[i + 1]?.turnId !== turnId) end(turnId)
    })
    // only its end was missed; a message from here that is on its way isn't part of it
    if (fresh.length === 0 && kept && kept.event.kind !== 'turn_end' && kept.event.kind !== 'user') end(turns[0]?.id)
  }

  /** Keeps in mind what is in `events`. */
  private note(e: AgentEvent): void {
    if (e.kind === 'user') this.done.add(e.uuid ?? '')
    else if (e.kind === 'assistant_text' || e.kind === 'thinking') this.done.add(e.messageId)
    else if (e.kind === 'tool_result') this.done.add(e.toolUseId)
    else if (e.kind === 'tool_use') this.ctx.started.add(e.toolUseId)
    else if (e.kind === 'permission_request') this.unanswered.set(e.toolUseId, e.requestId)
    else if (e.kind === 'permission_resolved') for (const [item, id] of this.unanswered) if (id === e.requestId) this.unanswered.delete(item)
  }

  private async startTurn(msg: Message): Promise<void> {
    const threadId = await this.ensureThread()
    if (this.turnId) {
      // a window was faster: after that one
      this.queue.unshift(msg)
      this.turnStarting = false
      return
    }
    if (msg.command) {
      const { name, args } = msg.command
      await this.settle(threadId)
      this.reviewing = name === 'review'
      // it has begun with `turn/started`, which has the name to stop it by
      if (name === 'compact') await this.deps.host.request('thread/compact/start', { threadId })
      else await this.deps.host.request('review/start', { threadId, target: args ? { type: 'custom', instructions: args } : { type: 'uncommittedChanges' } })
      return
    }
    const typed = commandIn(msg.text)
    const skill = typed && (await this.listSkills(false).catch(() => [] as SkillMetadata[])).find((s) => s.name === typed.name)
    const text = skill ? `$${skill.name}${typed.args ? ` ${typed.args}` : ''}` : msg.text
    const policy = MODE_POLICY[this.mode]
    const input: UserInput[] = [
      ...(skill ? [{ type: 'skill' as const, name: skill.name, path: skill.path }] : []),
      ...msg.images.map((i): UserInput => ({ type: 'image', url: `data:${i.mediaType};base64,${i.data}` })),
      ...(text ? [{ type: 'text' as const, text, text_elements: [] as [] }] : []),
    ]
    this.ctx.planToolUseId = null
    const res = await this.deps.host.request<{ turn: Turn }>('turn/start', {
      threadId,
      input,
      clientUserMessageId: msg.uuid,
      approvalPolicy: policy.approval,
      sandboxPolicy: policy.policy,
      summary: this.summary.showThinking ? 'auto' : 'none',
      ...(this.summary.model ? { model: this.summary.model } : {}),
      ...(this.summary.options.effort ? { effort: this.summary.options.effort } : {}),
    })
    this.turnId = res.turn.id
    this.turnStarting = false
  }

  private async listSkills(forceReload: boolean): Promise<SkillMetadata[]> {
    const r = await this.deps.host.request<{ data: { skills: SkillMetadata[] }[] }>('skills/list', { cwds: [this.summary.cwd], forceReload })
    return r.data.flatMap((e) => e.skills).filter((s) => s.enabled)
  }

  private denyAllPending(): void {
    for (const [requestId, p] of this.pending) {
      this.emit({ kind: 'permission_resolved', requestId, behavior: 'deny' })
      p.resolve(p.kind === 'userInput' ? { answers: {} } : { decision: 'cancel' })
    }
    this.pending.clear()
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

  private emit(event: AgentEvent, at?: number): void {
    const ts = at ?? (this.deps.now ?? Date.now)()
    const live = isLiveOnly(event)
    const env: EventEnvelope = { seq: live ? this.seq : ++this.seq, ts, event }
    if (!live && !this.closing) {
      this.events.push(env)
      this.deps.persist(this.id, env)
      this.summary.updatedAt = env.ts
      if (this.shared) this.note(event)
    }
    for (const fn of this.listeners) fn(env)
  }
}

