import { isKimiMode, type AgentEvent, type Effort, type KimiMode, type TaskStatus } from '../../src/host-sessions/protocol.ts'
import { toCard, toResult } from './tools.ts'
import type { KimiPermission, WireLine, WireLoopEvent, WireOrigin, WirePart, WireUsage } from './types.ts'

const EFFORTS = new Set<string>(['low', 'medium', 'high', 'xhigh', 'max'])
export const isEffort = (v: unknown): v is Effort => EFFORTS.has(String(v))
const textIn = (parts: WirePart[]) => parts.flatMap((p) => (p.type === 'text' ? p.text : [])).join('\n')
const totalOf = (u: WireUsage = {}) => (u.inputOther ?? 0) + (u.inputCacheRead ?? 0) + (u.inputCacheCreation ?? 0) + (u.output ?? 0)
const shortened = (s: string) => (s.length > 200 ? `${s.slice(0, 197)}…` : s)
const notice = (text: string, level: 'info' | 'warning' = 'info', source = 'kimi'): AgentEvent => ({ kind: 'notice', level, source, text })

const TASK_ENDS: Record<string, TaskStatus> = { completed: 'completed', failed: 'failed', timed_out: 'failed' }

/** What somebody wrote, by what it was sent as; null when nobody did. */
function wordsOf(input: WirePart[], origin: WireOrigin | undefined): string | null {
  switch (origin?.kind ?? 'user') {
    case 'user': {
      const [skill] = origin?.skillActivations ?? []
      return skill ? `/${skill.skillName} ${skill.skillArgs ?? ''}`.trim() : textIn(input).trim()
    }
    // the text is all of the skill then
    case 'skill_activation':
      return `/${origin!.skillName ?? 'skill'} ${origin!.skillArgs ?? ''}`.trim()
    case 'plugin_command':
      return `/${origin!.commandName ?? 'command'} ${origin!.commandArgs ?? ''}`.trim()
    case 'system_trigger':
      // what a subagent was asked, below what it is told about the folder
      return origin!.name === 'subagent' ? textIn(input).replace(/^<git-context\b[^]*?(?:\/>|<\/git-context>)\s*/, '').trim() : null
    default:
      return null
  }
}

/**
 * Turns Kimi's own record of an agent into what the page shows. It is the only place where a conversation comes from,
 * whoever had it: the page, a window, or both in turn.
 */
export class WireReader {
  /** the lines read so far */
  lines = 0
  /** what it is at */
  turn: { id: number; at: number; steps: number } | null = null
  /** it goes on with what somebody wrote meanwhile: another turn begins at once */
  next = false
  /** tool calls that haven't given anything back */
  readonly calls = new Set<string>()
  /** what it waits for an answer to, and which call that is about */
  readonly asks = new Map<string, string>()
  /** what goes on in the background, commands and subagents, by the name that stops it */
  readonly tasks = new Map<string, { taskId: string; description: string; agent?: string }>()
  tokens = 0
  /** how much was in its context after the last step */
  used = 0
  model: string | null = null
  effort: Effort | null = null
  goal: { objective: string; status: string } | null = null
  private readonly session: string
  private readonly cwd: string
  private permission: KimiPermission = 'manual'
  private planning = false
  private shown: KimiMode = 'manual'
  private readonly denied = new Set<string>()
  private last = 0

  constructor(session: string, cwd: string) {
    this.session = session
    this.cwd = cwd
  }

  get mode(): KimiMode {
    return this.planning ? 'plan' : this.permission
  }

  /** what it asks by when it isn't planning */
  get asksBy(): KimiPermission {
    return this.permission
  }

  read(l: WireLine): AgentEvent[] {
    this.lines++
    this.last = l.time ?? this.last
    try {
      return this.heard(l)
    } catch (err) {
      // a newer Kimi can write it differently: the rest still counts
      console.warn(`[kimi] a line of its record can’t be read (${l.type}): ${err instanceof Error ? err.message : String(err)}`)
      return []
    }
  }

  private heard(l: WireLine): AgentEvent[] {
    switch (l.type) {
      case 'turn.prompt': {
        // one that never ended: the program went away in the middle of it
        const cut = this.close()
        this.next = false
        this.turn = { id: l.turnId, at: this.last, steps: 0 }
        const text = wordsOf(l.input, l.origin)
        const images = l.input.filter((p) => p.type === 'image_url').length
        if (l.origin?.kind === 'cron_job') return [...cut, notice(`On its schedule: ${shortened(textIn(l.input).trim())}`)]
        return text === null || (!text && images === 0) ? cut : [...cut, { kind: 'user', text, ...(l.promptId ? { uuid: l.promptId } : {}), ...(images > 0 ? { images } : {}) }]
      }
      case 'turn.ended':
        return this.ended(l)
      case 'context.append_message':
        return this.shell(l.message)
      case 'context.append_loop_event':
        return this.step(l.event)
      case 'usage.record':
        this.tokens += totalOf(l.usage)
        return []
      case 'interaction.request': {
        const call = l.toolCallId ?? l.id
        this.asks.set(l.id, call)
        if (l.kind === 'question') {
          const { name, input } = toCard('AskUserQuestion', l.request as unknown as Record<string, unknown>, undefined, this.cwd)
          return [...this.use(call, name, input), { kind: 'permission_request', requestId: l.id, toolUseId: call, toolName: name, input }]
        }
        const { toolName, display } = l.request
        const { name, input } = toCard(toolName, undefined, display, this.cwd)
        return [...this.use(call, name, input), { kind: 'permission_request', requestId: l.id, toolUseId: call, toolName: name, input }]
      }
      case 'interaction.resolved': {
        const call = this.asks.get(l.id)
        if (call === undefined) return []
        this.asks.delete(l.id)
        const { decision, scope, answers, cancelled } = l.response ?? {}
        const yes = decision === 'approved' || (answers !== undefined && !cancelled)
        if (decision === 'rejected') this.denied.add(call)
        return [{ kind: 'permission_resolved', requestId: l.id, behavior: yes ? 'allow' : 'deny', ...(yes && scope === 'session' ? { always: true } : {}) }]
      }
      case 'context.undone':
        return [notice(`${l.turns === 1 ? 'The last message was' : `The last ${l.turns} messages were`} taken back in the terminal: Kimi doesn’t remember ${l.turns === 1 ? 'it' : 'them'} any more.`)]
      case 'permission.set_mode':
        this.permission = isKimiMode(l.mode) ? l.mode : 'manual'
        return this.modeNews()
      case 'plan_mode.enter':
      case 'plan_mode.exit':
      case 'plan_mode.cancel':
        this.planning = l.type === 'plan_mode.enter'
        return this.modeNews()
      case 'config.update':
      case 'profile.bind':
        return this.settings(l.modelAlias, l.thinkingEffort)
      case 'full_compaction.begin':
        return [{ kind: 'compacting', on: true }]
      case 'full_compaction.complete':
        this.used = 0
        return [{ kind: 'compacting', on: false }, notice('The conversation was summarized to make room.'), { kind: 'context', tokens: null }]
      case 'full_compaction.cancel':
        return [{ kind: 'compacting', on: false }, ...(l.error ? [notice(`The conversation couldn’t be summarized: ${l.error.message ?? 'no reason given'}`, 'warning')] : [])]
      case 'task.started': {
        const { taskId, description, command, kind, parentToolCallId } = l.info
        // a subagent has lines of its own
        if (kind === 'agent' || kind === 'subagent') return []
        const said = description || command || 'A command'
        this.tasks.set(taskId, { taskId, description: said })
        return [{ kind: 'task', taskId, status: 'running', description: said, ...(parentToolCallId ? { toolUseId: parentToolCallId } : {}) }]
      }
      case 'task.terminated': {
        const task = this.tasks.get(l.info.taskId)
        if (!task || task.agent) return []
        return this.over(l.info.taskId, TASK_ENDS[l.info.status ?? ''] ?? 'stopped')
      }
      case 'subagent.spawned': {
        const description = l.description ?? l.subagentName ?? 'Subagent'
        this.tasks.set(l.subagentId, { taskId: l.taskId ?? l.subagentId, description, agent: l.subagentName ?? 'agent' })
        return [{ kind: 'task', taskId: l.subagentId, status: 'running', description, ...(l.subagentName ? { subagentType: l.subagentName } : {}), ...(l.parentToolCallId ? { toolUseId: l.parentToolCallId } : {}) }]
      }
      case 'subagent.completed':
        return this.over(l.subagentId, 'completed')
      case 'subagent.failed':
        return this.over(l.subagentId, 'failed', l.error)
      case 'subagent.cancelled':
        return this.over(l.subagentId, 'stopped')
      case 'goal.create':
        this.goal = { objective: l.objective, status: 'active' }
        return [notice(`Kimi works until this is reached: “${shortened(l.objective)}” (/goal pause holds it, /goal clear drops it)`, 'info', 'goal')]
      case 'goal.update':
        return this.goalNews(l.status, l.reason)
      case 'goal.clear': {
        const { goal } = this
        this.goal = null
        return goal && goal.status !== 'complete' ? [notice('The goal is dropped.', 'info', 'goal')] : []
      }
      default:
        return []
    }
  }

  /** Nothing more comes in this turn, though it didn't end: its program is gone. */
  close(): AgentEvent[] {
    const { turn } = this
    if (!turn) return []
    const left = [
      ...[...this.asks.keys()].map((requestId): AgentEvent => ({ kind: 'permission_resolved', requestId, behavior: 'deny' })),
      ...[...this.calls].map((id): AgentEvent => ({ kind: 'tool_result', toolUseId: id, content: 'Stopped', isError: true })),
    ]
    this.asks.clear()
    this.calls.clear()
    this.turn = null
    return [...left, { kind: 'turn_end', costUsd: 0, durationMs: Math.max(0, this.last - turn.at), isError: false, numTurns: turn.steps, tokens: this.tokens, stopped: true }]
  }

  /** What went on in the background ended with its program, too. */
  lost(): AgentEvent[] {
    return [...this.tasks.keys()].flatMap((id) => this.over(id, 'stopped'))
  }

  private over(id: string, status: TaskStatus, summary?: string): AgentEvent[] {
    const task = this.tasks.get(id)
    if (!task) return []
    this.tasks.delete(id)
    return [{ kind: 'task', taskId: id, status, description: task.description, ...(summary ? { summary } : {}) }]
  }

  private use(id: string, name: string, input: Record<string, unknown>): AgentEvent[] {
    const known = this.calls.has(id)
    this.calls.add(id)
    return known ? [] : [{ kind: 'tool_use', toolUseId: id, name, input }]
  }

  private modeNews(): AgentEvent[] {
    if (this.mode === this.shown) return []
    this.shown = this.mode
    return [{ kind: 'mode', mode: this.mode }]
  }

  private settings(model: string | undefined, thinking: string | undefined): AgentEvent[] {
    const out: AgentEvent[] = []
    if (model && model !== this.model) out.push({ kind: 'model', model: (this.model = model) })
    if (isEffort(thinking) && thinking !== this.effort) out.push({ kind: 'effort', effort: (this.effort = thinking) })
    // one that doesn't think has no level
    else if (thinking !== undefined && !isEffort(thinking)) this.effort = null
    return out
  }

  /** A command somebody ran in the window with `!`: it is no turn. */
  private shell({ content, origin }: { content: WirePart[]; origin?: WireOrigin }): AgentEvent[] {
    if (origin?.kind !== 'shell_command') return []
    const text = textIn(content)
    if (origin.phase === 'input') return [{ kind: 'user', text: `!${/<bash-input>\n?([^]*?)\n?<\/bash-input>/.exec(text)?.[1] ?? text}` }]
    const [out, err] = ['stdout', 'stderr'].map((s) => new RegExp(`<bash-${s}>([^]*?)</bash-${s}>`).exec(text)?.[1].trimEnd() ?? '')
    return [{ kind: 'command_output', text: [out, err].filter(Boolean).join('\n') || '(no output)' }]
  }

  private step(e: WireLoopEvent): AgentEvent[] {
    switch (e.type) {
      case 'step.begin':
        if (this.turn) this.turn.steps++
        return []
      case 'step.end': {
        const used = totalOf(e.usage)
        if (used === 0 || used === this.used) return []
        this.used = used
        return [{ kind: 'context', tokens: used, ...(this.effort ? { effort: this.effort } : {}) }]
      }
      case 'content.part': {
        const messageId = `${e.stepUuid}:${e.block}`
        if (e.part.type === 'think') return e.part.think.trim() ? [{ kind: 'thinking', messageId, text: e.part.think.trim() }] : []
        return e.part.type === 'text' && e.part.text.trim() ? [{ kind: 'assistant_text', messageId, text: e.part.text.trim() }] : []
      }
      case 'tool.call': {
        const { name, input } = toCard(e.name, e.args, e.display, this.cwd)
        return this.use(e.toolCallId, name, input)
      }
      case 'tool.result':
        this.calls.delete(e.toolCallId)
        return [toResult(e.toolCallId, e.result, this.denied.delete(e.toolCallId))]
    }
  }

  private ended(l: Extract<WireLine, { type: 'turn.ended' }>): AgentEvent[] {
    const { turn } = this
    if (!turn) return []
    this.next = l.continuation === 'turn'
    const cut = [...this.calls].map((id): AgentEvent => ({ kind: 'tool_result', toolUseId: id, content: 'Stopped', isError: true }))
    const asked = [...this.asks.keys()].map((requestId): AgentEvent => ({ kind: 'permission_resolved', requestId, behavior: 'deny' }))
    this.calls.clear()
    this.asks.clear()
    this.turn = null
    const failed = l.reason === 'failed' || l.reason === 'blocked'
    return [
      ...asked,
      ...cut,
      ...(failed ? [{ kind: 'error' as const, message: l.error?.message ?? (l.reason === 'blocked' ? 'A hook on the host stopped this.' : 'Kimi stopped because of an error.') }] : []),
      ...(l.reason === 'completed' ? [{ kind: 'checkpoint' as const, assistantUuid: `${this.session}/${turn.id}` }] : []),
      { kind: 'turn_end', costUsd: 0, durationMs: l.durationMs ?? Math.max(0, this.last - turn.at), isError: failed, numTurns: turn.steps, tokens: this.tokens, ...(l.reason === 'cancelled' ? { stopped: true } : {}) },
    ]
  }

  private goalNews(status: string | undefined, reason: string | undefined): AgentEvent[] {
    if (!this.goal || !status || status === this.goal.status) return []
    this.goal.status = status
    const why = reason ? ` ${reason}` : ''
    switch (status) {
      case 'active':
        return [notice('Kimi goes on with the goal.', 'info', 'goal')]
      case 'paused':
        return [notice('The goal is paused. /goal resume goes on with it.', 'info', 'goal')]
      case 'blocked':
        return [notice(`Kimi can’t get any further with the goal.${why} Write what it needs, then /goal resume.`, 'warning', 'goal')]
      case 'complete':
        return [notice('The goal is reached.', 'info', 'goal')]
      default:
        return []
    }
  }
}
