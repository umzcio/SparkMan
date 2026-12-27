import type { AgentEvent, Effort, TaskStatus } from '../../src/host-sessions/protocol.ts'
import type { Item, Snapshot, Turn } from './record.ts'
import { goesOn, HELPERS, resultOf, toCard } from './tools.ts'

const EFFORTS = new Set<string>(['low', 'medium', 'high', 'xhigh', 'max'])
export const isEffort = (v: unknown): v is Effort => EFFORTS.has(String(v))
export const notice = (text: string, level: 'info' | 'warning' = 'info', source = 'grok'): AgentEvent => ({ kind: 'notice', level, source, text })
export const SUMMARIZED = 'The conversation was summarized to make room.'
export const rewound = (n: number): AgentEvent => notice(`${n === 1 ? 'The last message was' : `The last ${n} messages were`} taken back in the terminal: Grok doesn’t remember ${n === 1 ? 'it' : 'them'} any more.`)

/** What was written; a picture stands in it by its number. */
export const wordsOf = ({ text, images }: Pick<Turn, 'text' | 'images'>): string => (images > 0 ? text.replace(/\[Image #\d+\] ?/g, '') : text).trim()

/** Where a fork can begin: the message that a turn ended with. */
export const checkpoint = (session: string, message: string): AgentEvent => ({ kind: 'checkpoint', assistantUuid: `${session}/${message}` })

/** What a page shows of what is in a record: the same, whoever had the conversation. */
export class RecordReader {
  turn: { at: number; steps: number } | null = null
  /** what goes on in the background: commands and subagents, by the call that began them */
  readonly tasks = new Map<string, string>()
  readonly calls = new Set<string>()
  private readonly session: string
  private readonly cwd: string
  private used = 0
  private model: string | null = null
  private effort: string | null = null

  constructor(session: string, cwd: string) {
    this.session = session
    this.cwd = cwd
  }

  read(items: Item[], now: Snapshot | null): { ts: number; event: AgentEvent }[] {
    const out = items.flatMap((i) => this.heard(i).map((event) => ({ ts: Math.round(i.at / 1000), event })))
    const ts = out.at(-1)?.ts ?? 0
    const add = (event: AgentEvent) => out.push({ ts, event })
    if (now?.model && now.model !== this.model) add({ kind: 'model', model: (this.model = now.model) })
    if (now && isEffort(now.effort) && now.effort !== this.effort) add({ kind: 'effort', effort: (this.effort = now.effort) as Effort })
    if (now && now.used > 0 && now.used !== this.used) add({ kind: 'context', tokens: (this.used = now.used) })
    return out
  }

  private heard(i: Item): AgentEvent[] {
    switch (i.kind) {
      case 'user': {
        // one that broke off, before it went on by itself
        const before = i.turn.own ? this.close() : []
        this.turn ??= { at: i.at / 1000, steps: 0 }
        const over = i.turn.tasks.flatMap((t) => this.over(t.call, t.failed ? 'failed' : 'completed'))
        return i.turn.own ? [...before, ...over] : [{ kind: 'user', text: wordsOf(i.turn), uuid: i.turn.id, ...(i.turn.images > 0 ? { images: i.turn.images } : {}) }]
      }
      case 'text':
      case 'thinking': {
        if (this.turn) this.turn.steps++
        const text = i.text.trim()
        return text ? [{ kind: i.kind === 'text' ? 'assistant_text' : 'thinking', messageId: i.id, text }] : []
      }
      case 'call': {
        if (this.turn) this.turn.steps++
        this.calls.add(i.call.id)
        const { name, input } = toCard(i.call.name, i.call.args, this.cwd)
        const helper = HELPERS.has(i.call.name)
        if (helper) this.tasks.set(i.call.id, String(input.description))
        return [{ kind: 'tool_use', toolUseId: i.call.id, name, input }, ...(helper ? [{ kind: 'task' as const, taskId: i.call.id, status: 'running' as const, description: String(input.description), toolUseId: i.call.id, ...(input.subagent_type ? { subagentType: String(input.subagent_type) } : {}) }] : [])]
      }
      case 'result': {
        this.calls.delete(i.call.id)
        const result = resultOf(i.call, i.result)
        const { input } = toCard(i.call.name, i.call.args, this.cwd)
        const background = !result.isError && (input.run_in_background === true || goesOn(i.result.text))
        if (!background) return [result, ...this.over(i.call.id, result.isError ? 'failed' : 'completed')]
        if (this.tasks.has(i.call.id)) return [result]
        const description = String(input.description ?? input.command)
        this.tasks.set(i.call.id, description)
        return [result, { kind: 'task', taskId: i.call.id, status: 'running', description, toolUseId: i.call.id }]
      }
      case 'end': {
        const { turn } = this
        if (!turn) return []
        this.turn = null
        const cut = [...this.calls].map((id): AgentEvent => ({ kind: 'tool_result', toolUseId: id, content: 'Stopped', isError: true }))
        this.calls.clear()
        return [...cut, ...(i.cancelled ? [] : [checkpoint(this.session, i.last)]), { kind: 'turn_end', costUsd: 0, durationMs: i.tookMs, isError: false, numTurns: turn.steps, ...(i.cancelled ? { stopped: true } : {}) }]
      }
      case 'summarized':
        return [notice(SUMMARIZED)]
      case 'rewound':
        return [rewound(i.turns)]
    }
  }

  private over(id: string, status: TaskStatus): AgentEvent[] {
    const description = this.tasks.get(id)
    if (description === undefined) return []
    this.tasks.delete(id)
    return [{ kind: 'task', taskId: id, status, description }]
  }

  /** Nothing more comes in this turn, though it didn't end: its program is gone. */
  close(): AgentEvent[] {
    const { turn } = this
    if (!turn) return []
    this.turn = null
    const cut = [...this.calls].map((id): AgentEvent => ({ kind: 'tool_result', toolUseId: id, content: 'Stopped', isError: true }))
    this.calls.clear()
    return [...cut, { kind: 'turn_end', costUsd: 0, durationMs: 0, isError: false, numTurns: turn.steps, stopped: true }]
  }

  /** What went on in the background ended with its program, too. */
  lost(): AgentEvent[] {
    return [...this.tasks.keys()].flatMap((id) => this.over(id, 'stopped'))
  }
}
