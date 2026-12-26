import type { AgentEvent, Effort, EventEnvelope } from '../../src/host-sessions/protocol.ts'
import { LEVELS } from './models.ts'
import { ASK_TOOL, questionsIn, textOf, toCard, todosIn, toResult } from './tools.ts'
import type { OmpBlock, OmpMessage } from './types.ts'

/** A line of a session file of omp. */
export interface OmpEntry {
  type: string
  id?: string
  parentId?: string | null
  timestamp?: string
  /** the first line of the session itself */
  cwd?: string
  title?: string
  parentSession?: string
  message?: OmpMessage & { toolCallId?: string; toolName?: string; isError?: boolean; details?: unknown; steering?: boolean; provider?: string; model?: string }
  customType?: string
  data?: Record<string, unknown>
  details?: unknown
  attribution?: string
  model?: string
  thinkingLevel?: string
  /** what a subagent was started with */
  agent?: string
  task?: string
  parentToolCallId?: string
  resolvedModel?: string
}

const callsOf = (content: OmpMessage['content']): Extract<OmpBlock, { type: 'toolCall' }>[] => (Array.isArray(content) ? content.filter((b) => b.type === 'toolCall') : [])
/** what omp puts before the task of a subagent */
const taskOf = (text: string) => text.replace(/^Complete assignment thoroughly:\s*/, '')

/** `/skill:name what for`, as somebody wrote it: omp keeps the whole skill in the message */
const calledSkill = (e: OmpEntry): string | null => {
  const d = (e.details ?? {}) as { name?: unknown; args?: unknown }
  return e.type === 'custom_message' && e.attribution === 'user' && typeof d.name === 'string' ? `/skill:${d.name} ${typeof d.args === 'string' ? d.args : ''}`.trim() : null
}

/** What somebody wrote, in a line of the file; null for all others. */
export function writtenIn(e: OmpEntry): string | null {
  const m = e.message
  if (e.type === 'message' && m?.role === 'user' && (m.attribution ?? 'user') === 'user') return textOf(m.content)
  return calledSkill(e)
}

/** The lines that belong to the conversation as it is now: omp keeps what was taken back in the same file. */
export function branchOf(entries: OmpEntry[]): OmpEntry[] {
  const known = new Map(entries.flatMap((e) => (e.id ? [[e.id, e]] : [])))
  // what a call cost can be written down beside the conversation
  let at = entries.findLast((e) => e.id && e.parentId !== undefined && e.type !== 'model_usage')
  const on = new Set<OmpEntry>()
  while (at && !on.has(at)) {
    on.add(at)
    at = at.parentId ? known.get(at.parentId) : undefined
  }
  return entries.filter((e) => on.has(e))
}

/** Turns omp's own record of a conversation into what the page shows. */
export class EntryReader {
  private readonly cwd: string
  private readonly agent: boolean
  private seq = 0
  private turn: { at: number; steps: number } | null = null
  private readonly open = new Map<string, { tool: string; name: string }>()
  private tokens = 0
  private model = ''
  private effort = ''
  private last = 0

  constructor(cwd: string, agent = false) {
    this.cwd = cwd
    this.agent = agent
  }

  read(e: OmpEntry): EventEnvelope[] {
    this.last = Date.parse(e.timestamp ?? '') || this.last
    return this.events(e).map((event): EventEnvelope => ({ seq: ++this.seq, ts: this.last, event }))
  }

  /** Nothing more comes in this turn: omp ended in the middle of it. */
  close(): EventEnvelope[] {
    return this.turn ? this.done({ stopped: true }).map((event) => ({ seq: ++this.seq, ts: this.last, event })) : []
  }

  private begin(): void {
    this.turn ??= { at: this.last, steps: 0 }
  }

  private done(how: { stopped?: boolean; error?: string; at?: string }): AgentEvent[] {
    const { turn } = this
    this.turn = null
    if (!turn) return []
    const cut = [...this.open.keys()].map((id): AgentEvent => toResult(id, 'Stopped', true, []))
    this.open.clear()
    return [
      ...cut,
      ...(how.error ? [{ kind: 'error' as const, message: how.error }] : []),
      ...(how.at && !this.agent ? [{ kind: 'checkpoint' as const, assistantUuid: how.at }] : []),
      { kind: 'turn_end', costUsd: 0, durationMs: Math.max(0, this.last - turn.at), isError: how.error !== undefined, numTurns: turn.steps, tokens: this.tokens, ...(how.stopped ? { stopped: true } : {}) },
    ]
  }

  private events(e: OmpEntry): AgentEvent[] {
    const uuid = e.id ?? `line-${this.seq}`
    if (e.type === 'model_change' && e.model && e.model !== this.model) return [{ kind: 'model', model: (this.model = e.model) }]
    if (e.type === 'thinking_level_change') {
      const effort = LEVELS.find((l) => l === e.thinkingLevel)
      return effort && effort !== this.effort ? [{ kind: 'effort', effort: (this.effort = effort) as Effort }] : []
    }
    if (e.type === 'compaction') return [{ kind: 'notice', level: 'info', source: 'omp', text: 'The conversation was summarized to make room.' }]
    const skill = calledSkill(e)
    if (skill !== null) {
      this.begin()
      return [{ kind: 'user', text: skill, uuid }]
    }
    const m = e.type === 'message' ? e.message : undefined
    if (!m) return []
    if (m.role === 'user') {
      // omp says things to its model as well; a subagent gets all it knows that way
      if (!this.agent && (m.attribution ?? 'user') !== 'user') return []
      this.begin()
      const images = Array.isArray(m.content) ? m.content.filter((b) => b.type === 'image').length : 0
      const text = textOf(m.content)
      return [{ kind: 'user', text: this.agent ? taskOf(text) : text, uuid, ...(images ? { images } : {}) }]
    }
    if (m.role === 'toolResult') {
      const call = this.open.get(m.toolCallId ?? '')
      if (!call) return []
      this.open.delete(m.toolCallId!)
      const todos = call.tool === 'todo' && m.isError !== true ? todosIn(m.details) : null
      return [...(todos ? [{ kind: 'tool_use' as const, toolUseId: m.toolCallId!, name: call.name, input: todos }] : []), toResult(m.toolCallId!, m.content, m.isError === true, [])]
    }
    if (m.role !== 'assistant') return []
    this.begin()
    this.turn!.steps++
    const out: AgentEvent[] = []
    for (const [i, b] of (Array.isArray(m.content) ? m.content : []).entries()) {
      if (b.type === 'thinking' && b.thinking.trim()) out.push({ kind: 'thinking', messageId: `${uuid}-${i}`, text: b.thinking })
      else if (b.type === 'text' && b.text.trim()) out.push({ kind: 'assistant_text', messageId: `${uuid}-${i}`, text: b.text })
      else if (b.type === 'toolCall') {
        const asks = b.name === 'ask' || b.name === ASK_TOOL.name
        const card = asks ? { name: 'AskUserQuestion', input: { questions: questionsIn(b.arguments) } } : toCard(b.name, b.arguments, this.cwd)
        this.open.set(b.id, { tool: b.name, name: card.name })
        out.push({ kind: 'tool_use', toolUseId: b.id, ...card })
      }
    }
    if (m.usage && m.usage.totalTokens > 0) {
      this.tokens += m.usage.totalTokens
      out.push({ kind: 'context', tokens: m.usage.totalTokens })
    }
    // it goes on after its tools
    if (callsOf(m.content).length > 0 && m.stopReason !== 'aborted' && m.stopReason !== 'error') return out
    return [...out, ...this.done({ at: uuid, ...(m.stopReason === 'aborted' ? { stopped: true } : m.stopReason === 'error' ? { error: m.errorMessage ?? 'It stopped with an error.' } : {}) })]
  }
}

/** All of a conversation at once; with `over`, its last turn is closed when omp ended in the middle of it. */
export function toEvents(entries: OmpEntry[], cwd: string, over: boolean): EventEnvelope[] {
  const reader = new EntryReader(cwd)
  const events = branchOf(entries).flatMap((e) => reader.read(e))
  return over ? [...events, ...reader.close()] : events
}
