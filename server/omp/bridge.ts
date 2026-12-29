// Runs inside omp, not in SparkMan: an extension that omp loads in a tmux window (see windows.ts), and, once `pnpm omp:share
// on` put it into omp's own folder, in every omp somebody starts in a terminal. It lets SparkMan take part in the session
// that is open there, through a socket only this user can open: SparkMan hears what omp does, in the words of omp's own
// RPC mode where there are any, and can write, answer and switch as somebody at the window can.
import { chmodSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { dirname, join } from 'node:path'

// ---- the part of omp's extension API that is used here ----

type Block = { type: string; [key: string]: unknown }
interface Approval {
  approvalId: string
  toolCallId: string
  toolName: string
  prompt: { full: string; session?: string }
  /** false for a protected folder: omp takes the answer only from its own dialog */
  answerable: boolean
}
interface AskQuestion {
  id: string
  question: string
  header?: string
  multi?: boolean
  options: { label: string; description?: string }[]
}
interface AskResult {
  kind: 'submit' | 'chat'
  results?: { question: string; selectedOptions: string[]; customInput?: string }[]
}
interface Entry {
  type: string
  id: string
  customType?: string
  message?: Record<string, unknown>
  [key: string]: unknown
}
interface Model {
  provider: string
  id: string
}
interface Context {
  agent: { kind: 'main' | 'sub'; id: string; name: string }
  hasUI: boolean
  ui: {
    askDialog?(questions: AskQuestion[], options: { signal?: AbortSignal }): Promise<AskResult | undefined>
    getEditorText(): string
    setEditorText(text: string): void
    setStatus(key: string, text: string | undefined): void
  }
  model?: Model
  modelRegistry: { refresh(strategy?: string): Promise<unknown> }
  models: { resolve(ref: string): Model | undefined }
  sessionManager: { getSessionFile(): string | undefined; getSessionId(): string; getCwd(): string; getBranch(): Entry[] }
  isIdle(): boolean
  hasPendingMessages(): boolean
  abort(): void
  compact(focus?: string): Promise<void>
  resolveToolApproval(id: string, answer: 'once' | 'session' | 'deny'): boolean
  setInterval(fn: () => void, ms: number): unknown
}
interface Api {
  // each event has a form of its own; those used here are read field by field
  on(event: string, handler: (event: Record<string, unknown>, ctx: Context) => unknown): void
  registerTool(tool: Record<string, unknown>): void
  sendUserMessage(content: string | Block[], options?: { deliverAs?: 'steer' | 'followUp' }): Promise<void>
  setModel(model: Model): Promise<boolean>
  setThinkingLevel(level: string): void
  getThinkingLevel(): string | undefined
  getCommands(): { name: string; description?: string; source?: string }[]
}

// ---- what is said about the session ----

type Frame = { type: string; [key: string]: unknown }
interface Rule {
  /** let everything through that omp doesn't insist on */
  all: boolean
  /** and otherwise these tools */
  tools: string[]
}

/** how long a lookup may take, and what the model is told when SparkMan isn't there to answer it */
const LOOKUP_MS = 60_000
const AWAY = 'SparkMan can’t be reached right now.'
/** what is kept for a SparkMan that was away */
const KEPT_CHARS = 24_000_000
const LONGEST = 400_000
const clip = (s: string) => (s.length > LONGEST ? `${s.slice(0, LONGEST)}\n… (${s.length - LONGEST} more characters)` : s)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** The content of a message or a result, without what would take the line apart. */
const slim = (content: unknown): unknown =>
  typeof content === 'string' ? clip(content) : Array.isArray(content) ? content.filter(isObject).map((b) => (typeof b.text === 'string' ? { ...b, text: clip(b.text) } : b)) : content

/** `/skill:name what for`, as somebody wrote it: omp keeps the whole skill in the message */
const called = (m: Record<string, unknown>, text: string): string => {
  const d = isObject(m.details) ? m.details : {}
  return str(d.name) ? `/skill:${str(d.name)} ${str(d.args)}`.trim() : text
}

/** One session in one window. */
class Bridge {
  private readonly pi: Api
  private readonly ctx: Context
  private readonly socket: string
  private open = false
  /** somebody started this omp themselves */
  private readonly own: boolean
  /** the conversation in the window when this began */
  readonly session: string
  private readonly instance = `${process.pid}-${Date.now()}`
  private readonly server: Server
  private readonly there = new Set<Socket>()
  private readonly kept: { n: number; line: string }[] = []
  private keptChars = 0
  private n = 0
  private messages = 0
  private at: string | null = null
  /** what was written in SparkMan, until omp has it in the conversation */
  private readonly mine: { uuid: string; text: string; /** omp makes something else of it */ command?: boolean }[] = []
  private readonly calls = new Map<string, Frame>()
  private readonly asked = new Map<string, Frame>()
  private readonly answers = new Map<string, (said: string | null) => void>()
  private readonly approvals = new Map<string, Context>()
  private readonly helpers = new Map<string, Frame>()
  private readonly lookups = new Map<string, () => void>()
  private rule: Rule = { all: false, tools: [] }
  private turnAt: number | null = null
  private last = ''
  private gone = false

  /** `lazy`: somebody's own omp, whose session is nobody's until something is written in it */
  constructor(pi: Api, ctx: Context, socket: string, lazy: boolean, own: boolean, onNew: (ctx: Context) => void) {
    this.own = own
    this.pi = pi
    this.ctx = ctx
    this.socket = socket
    this.session = ctx.sessionManager.getSessionId()
    this.server = createServer((s) => this.meet(s))
    this.server.on('error', () => undefined)
    if (!lazy || ctx.sessionManager.getBranch().some((e) => e.message?.role === 'user')) this.listen()
    // omp doesn't tell when somebody picks another model, nor about every change of the conversation
    ctx.setInterval(() => {
      if (this.gone) return
      if (ctx.sessionManager.getSessionId() !== this.session) onNew(ctx)
      else this.settings()
    }, 700)
  }

  private listen(): void {
    if (this.open || this.gone) return
    this.open = true
    rmSync(this.socket, { force: true })
    this.server.listen(this.socket, () => chmodSync(this.socket, 0o600))
  }

  /** The conversation so far, without what only omp's model needs. */
  private history(): Entry[] {
    return this.ctx.sessionManager.getBranch().map((e): Entry => {
      if (e.type === 'custom') return { type: e.type, id: e.id, parentId: e.parentId, timestamp: e.timestamp }
      const { message: m } = e
      return m ? { ...e, message: { ...m, content: slim(m.content), ...(m.toolName === 'todo' ? {} : { details: undefined }) } } : { ...e, content: undefined, systemPrompt: undefined }
    })
  }

  /** `lasting`: SparkMan gets it later when it isn't there now */
  say(frame: Frame, lasting = true): void {
    if (this.gone) return
    if (lasting) {
      const line = JSON.stringify({ ...frame, n: ++this.n })
      this.kept.push({ n: this.n, line })
      this.keptChars += line.length
      while (this.keptChars > KEPT_CHARS && this.kept.length > 1) this.keptChars -= this.kept.shift()!.line.length
      for (const s of this.there) s.write(`${line}\n`)
    } else for (const s of this.there) s.write(`${JSON.stringify(frame)}\n`)
  }

  private settings(): void {
    const now = this.now()
    const line = JSON.stringify(now)
    if (line === this.last) return
    this.last = line
    this.say({ type: 'window_settings', ...now })
  }

  private now(): Record<string, unknown> {
    const { model } = this.ctx
    return { model: model ? `${model.provider}/${model.id}` : null, thinking: this.pi.getThinkingLevel() ?? null, sessionFile: this.ctx.sessionManager.getSessionFile() ?? null }
  }

  private meet(s: Socket): void {
    s.setEncoding('utf8')
    let rest = ''
    s.on('data', (d: string) => {
      const lines = (rest + d).split('\n')
      rest = lines.pop() ?? ''
      for (const l of lines) if (l.trim()) this.hear(s, l)
    })
    s.on('error', () => undefined)
    s.on('close', () => {
      this.there.delete(s)
      if (this.there.size === 0) for (const lost of [...this.lookups.values()]) lost()
    })
    s.write(`${JSON.stringify({ type: 'ready' })}\n`)
  }

  private hear(s: Socket, line: string): void {
    let f: Frame
    try {
      f = JSON.parse(line) as Frame
    } catch {
      return
    }
    const answer = (a: Record<string, unknown>) => s.write(`${JSON.stringify({ type: 'response', id: f.id, command: f.type, ...a })}\n`)
    Promise.resolve()
      .then(() => this.do(s, f))
      .then((data) => answer({ success: true, data }), (e: unknown) => answer({ success: false, error: e instanceof Error ? e.message : String(e) }))
  }

  private async do(s: Socket, f: Frame): Promise<unknown> {
    const { pi, ctx } = this
    switch (f.type) {
      case 'hello':
        return { ...this.now(), cwd: ctx.sessionManager.getCwd(), session: this.session }
      case 'follow': {
        // from where it was; everything, when it doesn't know this window yet
        const after = f.history === true ? this.n : f.instance === this.instance ? Number(f.after) || 0 : 0
        const missed = () => this.kept.filter((k) => k.n > after)
        const state = {
          instance: this.instance, n: this.n, own: this.own, ...this.now(), turnAt: this.turnAt, idle: ctx.isIdle(),
          calls: [...this.calls.values()], helpers: [...this.helpers.values()],
          pid: process.pid, lost: (missed()[0]?.n ?? after + 1) > after + 1,
          commands: pi.getCommands().map(({ name, description, source }) => ({ name, description, source })),
          ...(f.history === true ? { history: this.history() } : {}),
        }
        // first the answer, then what was missed, then what is still open
        setTimeout(() => {
          const all = missed()
          for (const k of all) s.write(`${k.line}\n`)
          for (const a of this.asked.values()) if (!all.some((k) => k.n === a.n)) s.write(`${JSON.stringify(a)}\n`)
          this.there.add(s)
        }, 0)
        return state
      }
      case 'prompt':
      case 'steer': {
        const text = str(f.message)
        const images = Array.isArray(f.images) ? (f.images as Block[]) : []
        this.mine.push({ uuid: str(f.uuid), text })
        const sent = pi.sendUserMessage(images.length > 0 ? [{ type: 'text', text }, ...images] : text, f.type === 'steer' || !ctx.isIdle() ? { deliverAs: 'steer' } : undefined)
        // it settles when the whole turn is over: only a refusal right away is an answer to this
        sent.catch((e: unknown) => {
          const i = this.mine.findIndex((m) => m.uuid === f.uuid)
          if (i < 0) return
          this.mine.splice(i, 1)
          this.say({ type: 'refused', uuid: f.uuid, error: e instanceof Error ? e.message : String(e) })
        })
        return null
      }
      case 'typed':
        return { text: ctx.ui.getEditorText().trim() }
      case 'draft':
        // a command such as /skill:name, for the composer: only omp's own input knows those
        if (ctx.ui.getEditorText().trim()) throw new Error('Somebody is writing in the window. Send it again when the line there is empty.')
        this.mine.push({ uuid: str(f.uuid), text: str(f.message), command: true })
        ctx.ui.setEditorText(str(f.message))
        return null
      case 'compact':
        await ctx.compact(str(f.message) || undefined)
        return null
      case 'abort':
        ctx.abort()
        return null
      case 'set_model': {
        // the list of models changes with what is being served
        const model = ctx.models.resolve(str(f.model)) ?? (await ctx.modelRegistry.refresh('offline').then(() => ctx.models.resolve(str(f.model))))
        if (!model || !(await pi.setModel(model))) throw new Error('omp doesn’t know this model yet. Quit omp in the window and open it again.')
        this.settings()
        return null
      }
      case 'set_thinking':
        pi.setThinkingLevel(str(f.level))
        this.settings()
        return null
      case 'set_rule':
        this.rule = { all: f.all === true, tools: Array.isArray(f.tools) ? f.tools.map(String) : [] }
        ctx.ui.setStatus('sparkman', `SparkMan: ${str(f.label)}`)
        return null
      case 'extension_ui_response': {
        const id = str(f.id)
        const asker = this.approvals.get(id)
        if (!asker) return false
        return asker.resolveToolApproval(id, f.value === undefined || /^deny/i.test(str(f.value)) ? 'deny' : /for this session/i.test(str(f.value)) ? 'session' : 'once')
      }
      case 'host_tool_result': {
        const [first] = (isObject(f.result) && Array.isArray(f.result.content) ? f.result.content : []) as Block[]
        this.answers.get(str(f.id))?.(str(first?.text))
        return null
      }
      default:
        throw new Error(`Unknown: ${f.type}`)
    }
  }

  // ---- what omp does ----

  event(e: Record<string, unknown>): void {
    switch (e.type) {
      case 'agent_start':
        this.turnAt ??= Date.now()
        return this.say({ type: 'agent_start', at: this.turnAt })
      case 'agent_end':
        if (e.willContinue === true && e.awaitingAsyncWork !== true) return
        this.turnAt = null
        this.calls.clear()
        this.say({ type: 'agent_end', leaf: this.ctx.sessionManager.getBranch().findLast((x) => x.message?.role === 'assistant')?.id })
        if (e.awaitingAsyncWork !== true) this.say({ type: 'session_settled' })
        return
      case 'message_start':
        if ((e.message as { role?: string }).role === 'assistant') this.at = `w${this.instance}-${++this.messages}`
        return
      case 'message_update': {
        const u = e.assistantMessageEvent as Record<string, unknown>
        if (u.type === 'text_delta') this.say({ type: 'message_update', messageId: this.at, assistantMessageEvent: { type: u.type, contentIndex: u.contentIndex, delta: u.delta } }, false)
        else if (u.type === 'text_end' || u.type === 'thinking_end') this.say({ type: 'message_update', messageId: this.at, assistantMessageEvent: { type: u.type, contentIndex: u.contentIndex, content: u.content } })
        return
      }
      case 'message_end':
        return this.message(e.message as Record<string, unknown>)
      case 'tool_execution_start': {
        const f = { type: 'tool_execution_start', toolCallId: e.toolCallId, toolName: e.toolName, args: { ...(isObject(e.args) ? e.args : {}), ...(e.intent ? { i: e.intent } : {}) } }
        this.calls.set(str(e.toolCallId), f)
        return this.say(f)
      }
      case 'tool_execution_end': {
        const r = isObject(e.result) ? e.result : {}
        this.calls.delete(str(e.toolCallId))
        return this.say({ type: 'tool_execution_end', toolCallId: e.toolCallId, toolName: e.toolName, isError: e.isError === true, result: { content: slim(r.content), ...(e.toolName === 'todo' ? { details: r.details } : {}) } })
      }
      case 'auto_retry_start':
        return this.say({ type: 'auto_retry_start', attempt: e.attempt, maxAttempts: e.maxAttempts, errorMessage: e.errorMessage })
      case 'auto_compaction_start':
        return this.say({ type: 'auto_compaction_start' })
      case 'auto_compaction_end':
        return this.say({ type: 'auto_compaction_end', aborted: e.aborted, skipped: e.skipped, errorMessage: e.errorMessage })
      case 'session_before_compact':
        return this.say({ type: 'manual_compaction_start' })
      case 'session_compact':
        return this.say({ type: 'manual_compaction_end' })
    }
  }

  private message(m: Record<string, unknown>): void {
    // a skill somebody called is one of these
    if (m.role === 'user' || (m.role === 'custom' && m.attribution === 'user')) {
      const text = typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? (m.content as Block[]) : []).flatMap((b) => (b.type === 'text' ? str(b.text) : [])).join('\n')
      const i = this.mine.findIndex((w) => w.command || w.text === text)
      const [its] = i < 0 ? [] : this.mine.splice(i, 1)
      const images = (Array.isArray(m.content) ? (m.content as Block[]) : []).filter((b) => b.type === 'image')
      this.say({ type: 'message_end', messageId: `w${this.instance}-u${++this.messages}`, message: { role: 'user', content: [{ type: 'text', text: clip(m.role === 'custom' ? called(m, text) : text) }, ...(its ? [] : images)], attribution: m.attribution }, ...(its ? { uuid: its.uuid } : {}) })
      this.listen()
    } else if (m.role === 'assistant') {
      this.say({ type: 'message_end', messageId: this.at, message: { role: 'assistant', content: slim(m.content), usage: m.usage, stopReason: m.stopReason, errorMessage: m.errorMessage } })
    }
  }

  /** `ctx`: of the one that asks, which can be a helper */
  approval(a: Approval, ctx: Context): void {
    // the next conversation in the window has nothing to do with SparkMan
    if (this.gone) return
    const routine = a.prompt.session !== undefined
    if (a.answerable && routine && (this.rule.all || this.rule.tools.includes(a.toolName))) {
      ctx.resolveToolApproval(a.approvalId, 'once')
      return
    }
    this.approvals.set(a.approvalId, ctx)
    const f: Frame = {
      type: 'extension_ui_request', method: 'select', approval: true, id: a.approvalId, toolCallId: a.toolCallId, title: a.prompt.full, answerable: a.answerable,
      options: ['Approve', ...(routine ? [a.prompt.session!] : []), 'Deny'], ...(ctx.agent.kind === 'sub' ? { helper: ctx.agent.name } : {}),
    }
    this.say(f)
    this.asked.set(a.approvalId, { ...f, n: this.n })
  }

  answered(id: string, by: string, approved: boolean): void {
    this.approvals.delete(id)
    if (this.asked.delete(id)) this.say({ type: 'extension_ui_request', method: 'cancel', targetId: id, by, approved })
  }

  /** The questions of the tool SparkMan gives omp: in the window and on the page, and whoever is first answers. */
  async ask(id: string, args: Record<string, unknown>, questions: AskQuestion[], signal: AbortSignal | undefined): Promise<string> {
    const key = `ask-${id}`
    const f: Frame = { type: 'host_tool_call', id: key, toolCallId: id, toolName: 'ask_user', arguments: args }
    const stop = new AbortController()
    const off = () => stop.abort()
    signal?.addEventListener('abort', off)
    const there = new Promise<string | null>((resolve) => this.answers.set(key, resolve))
    this.say(f)
    this.asked.set(key, { ...f, n: this.n })
    const here = this.ctx.ui.askDialog
      ? this.ctx.ui.askDialog(questions, { signal: stop.signal }).then(
          (r) => (r?.kind === 'submit' ? (r.results ?? []).map((x) => `${x.question}\n${[...x.selectedOptions, ...(x.customInput ? [x.customInput] : [])].join(', ') || '(no answer)'}`).join('\n\n') : null),
          () => null,
        )
      : new Promise<string | null>(() => undefined)
    let by = 'extension'
    const said = await Promise.race([there, here.then((r) => ((by = 'local'), r))])
    this.answers.delete(key)
    this.asked.delete(key)
    signal?.removeEventListener('abort', off)
    if (by === 'local') this.say({ type: 'host_tool_cancel', targetId: key, by })
    else stop.abort()
    return said ?? 'The user skipped the question. Use your best judgment.'
  }

  /** One of SparkMan's own lookups, which it answers itself. */
  look(id: string, tool: string, args: Record<string, unknown>): Promise<string> {
    if (this.there.size === 0) return Promise.resolve(AWAY)
    const key = `look-${id}`
    return new Promise<string>((resolve) => {
      const done = (said: string | null) => {
        clearTimeout(timer)
        this.answers.delete(key)
        this.lookups.delete(key)
        resolve(said ?? AWAY)
      }
      const timer = setTimeout(() => done(null), LOOKUP_MS)
      this.answers.set(key, done)
      this.lookups.set(key, () => done(null))
      this.say({ type: 'host_tool_call', id: key, toolCallId: id, toolName: tool, arguments: args }, false)
    })
  }

  helper(id: string, name: string, status: 'started' | 'completed'): void {
    const f: Frame = { type: 'subagent_lifecycle', payload: { id, status, ...(name ? { agent: name } : {}) } }
    if (status === 'started') this.helpers.set(id, f)
    else this.helpers.delete(id)
    this.say(f)
  }

  /** The window goes on with another conversation, or omp ends. */
  end(reason: 'switched' | 'closed'): void {
    if (this.gone) return
    this.say({ type: 'window_end', reason })
    this.gone = true
    this.ctx.ui.setStatus('sparkman', undefined)
    for (const s of this.there) s.end()
    if (!this.open) return
    this.server.close()
    rmSync(this.socket, { force: true })
  }
}

/** one for the whole of omp: its helpers load this again, and what they ask goes the same way */
const bridges = new Map<string, Bridge>()

const EVENTS = ['agent_start', 'agent_end', 'message_start', 'message_update', 'message_end', 'tool_execution_start', 'tool_execution_end', 'auto_retry_start', 'auto_compaction_start', 'auto_compaction_end', 'session_before_compact', 'session_compact']

/** `terminal`: somebody is looking at it */
export default function sparkman(pi: Api, env: Record<string, string | undefined> = process.env, terminal = process.stdin.isTTY === true): void {
  // SPARKMAN_OMP_WINDOWS: the folder for the sockets, in an omp that somebody started themselves
  const { SPARKMAN_OMP_WINDOW: window, SPARKMAN_OMP_WINDOWS: folder, SPARKMAN_OMP_ASK: tool, SPARKMAN_OMP_LOOKUPS: lookups } = env
  const socket = window ?? folder
  if (!socket) return
  const bridge = () => bridges.get(socket)
  const own = !window
  /** the window goes on with another conversation, which gets a socket of its own as soon as something is said in it */
  const next = (ctx: Context) => {
    bridge()?.end('switched')
    const { sessionManager: s } = ctx
    bridges.set(socket, new Bridge(pi, ctx, join(own ? folder! : dirname(window), `${s.getSessionId()}.sock`), true, own, next))
  }
  pi.on('session_start', (_, ctx) => {
    if (ctx.agent.kind !== 'main') bridge()?.helper(ctx.agent.id, ctx.agent.name, 'started')
    // without a window it works for another program, or for a script
    else if (own && !(ctx.hasUI && terminal)) return
    else if (own) next(ctx)
    else if (!bridge()) bridges.set(socket, new Bridge(pi, ctx, socket, false, false, next))
  })
  pi.on('session_switch', (_, ctx) => {
    if (ctx.agent.kind === 'main' && bridge()) next(ctx)
  })
  pi.on('session_shutdown', (_, ctx) => {
    if (ctx.agent.kind === 'main') {
      bridge()?.end('closed')
      bridges.delete(socket)
    } else bridge()?.helper(ctx.agent.id, ctx.agent.name, 'completed')
  })
  for (const name of EVENTS)
    pi.on(name, (e, ctx) => {
      if (ctx.agent.kind === 'main') bridge()?.event(e)
    })
  pi.on('tool_approval_requested', (e, ctx) => bridge()?.approval(e as unknown as Approval, ctx))
  pi.on('tool_approval_resolved', (e) => bridge()?.answered(str(e.approvalId), str(e.by), e.approved === true))
  for (const t of lookups ? (JSON.parse(lookups) as { name: string }[]) : [])
    pi.registerTool({
      ...t,
      approval: 'read',
      execute: async (id: string, args: Record<string, unknown>) => ({ content: [{ type: 'text', text: (await bridge()?.look(id, t.name, args)) ?? AWAY }] }),
    })
  if (!tool) return
  pi.registerTool({
    ...(JSON.parse(tool) as Record<string, unknown>),
    approval: 'read',
    execute: async (id: string, args: Record<string, unknown>, signal: AbortSignal | undefined) => {
      const raw = (Array.isArray(args.questions) ? args.questions : [args]).filter(isObject)
      const questions = raw.map((q, i) => ({
        id: `q${i + 1}`, question: str(q.question), ...(str(q.header) ? { header: str(q.header) } : {}), multi: q.multiSelect === true,
        options: (Array.isArray(q.options) ? q.options : []).map((o) => (isObject(o) ? { label: str(o.label), ...(str(o.description) ? { description: str(o.description) } : {}) } : { label: String(o) })).filter((o) => o.label),
      })).filter((q) => q.question)
      const said = questions.length > 0 ? await bridge()?.ask(id, args, questions, signal) : 'No question was in it. Give a list `questions`, each with a `question` and its `options`.'
      return { content: [{ type: 'text', text: said ?? 'Nobody can be asked here.' }] }
    },
  })
}
