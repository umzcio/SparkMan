import { existsSync } from 'node:fs'
import type { AgentEvent, Effort, EventEnvelope } from '../../src/host-sessions/protocol.ts'
import { callsIn, LogTail, resultIn, wordsOf, type LogLine } from './log.ts'
import { listOf, toCard, toResult } from './tools.ts'
import type { AcpCall } from './types.ts'

/** The record has a model's name and how hard it thinks in one. */
const modelOf = (name = ''): { model: string; effort?: Effort } => {
  const [, model, effort] = /^(.+?)(?:-(low|medium|high|xhigh|max))?$/.exec(name) ?? []
  return { model: model ?? '', ...(effort ? { effort: effort as Effort } : {}) }
}

/** What Antigravity passes on between a session and its subagents, and tells the model itself. */
const passedOn = (l: LogLine): { from: string; text: string } | null => {
  const m = /\[Message\] timestamp=\S+ sender=(\S+) priority=\S+ content=([\s\S]*?)\n?<\/SYSTEM_MESSAGE>/.exec(l.content ?? '')
  return m ? { from: m[1], text: m[2].trim() } : null
}

/** Turns Antigravity's own record of a conversation into what the page shows. */
export class LogReader {
  /** the lines read so far */
  lines = 0
  private readonly cwd: string
  private readonly agent: boolean
  private seq = 0
  private made: AcpCall[] = []
  private turn: { at: number; steps: number } | null = null
  private tokens = 0
  private model = ''
  private last = 0
  private stopped = false

  constructor(cwd: string, agent = false) {
    this.cwd = cwd
    this.agent = agent
  }

  read(l: LogLine): EventEnvelope[] {
    this.lines++
    const at = Date.parse(l.created_at ?? '') || this.last
    // a turn is over when the next one begins: the record has no line for that
    const before = l.type === 'USER_INPUT' && this.turn?.steps ? this.close() : []
    this.last = at
    return [...before, ...this.events(l, at).map((event): EventEnvelope => ({ seq: ++this.seq, ts: at, event }))]
  }

  /** Nothing more comes in this turn. */
  close(): EventEnvelope[] {
    const { turn } = this
    this.turn = null
    if (!turn) return []
    const cut = this.made.splice(0).map((call): AgentEvent => toResult({ ...call, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'Stopped' } }] }, false))
    const stopped = this.stopped || cut.length > 0
    this.stopped = false
    return [...cut, { kind: 'turn_end' as const, costUsd: 0, durationMs: Math.max(0, this.last - turn.at), isError: false, numTurns: turn.steps, tokens: this.tokens, ...(stopped ? { stopped: true } : {}) }].map((event) => ({ seq: ++this.seq, ts: this.last, event }))
  }

  private begin(at: number): void {
    this.turn ??= { at, steps: 0 }
  }

  private events(l: LogLine, at: number): AgentEvent[] {
    const uuid = `line-${l.step_index ?? this.lines}`
    if (l.type === 'USER_INPUT') {
      this.begin(at)
      return [{ kind: 'user', text: wordsOf(l).replace(/^\/plan (?=\S)/, ''), uuid }]
    }
    if (l.type === 'CHECKPOINT') return [{ kind: 'notice', level: 'info', source: 'antigravity', text: 'The conversation was summarized to make room.' }]
    if (l.source !== 'MODEL') {
      // what a subagent was asked to do
      const said = this.agent ? passedOn(l) : null
      if (!said) return []
      this.begin(at)
      return [{ kind: 'user', text: said.text, uuid }]
    }
    this.begin(at)
    if (l.type === 'PLANNER_RESPONSE') {
      this.turn!.steps++
      const used = (l.input_tokens ?? 0) + (l.cache_read_tokens ?? 0) + (l.output_tokens ?? 0)
      this.tokens += used
      const out: AgentEvent[] = []
      const { model, effort } = modelOf(l.model)
      if (model && model !== this.model) out.push({ kind: 'model', model: (this.model = model) })
      if (l.thinking?.trim()) out.push({ kind: 'thinking', messageId: `${uuid}-thinking`, text: l.thinking.trim() })
      if (l.content?.trim()) out.push({ kind: 'assistant_text', messageId: uuid, text: l.content.trim().replace(/\]\(file:\/\/(?=\/)/g, '](') })
      if (used > 0) out.push({ kind: 'context', tokens: used, ...(effort ? { effort } : {}) })
      for (const call of callsIn(l)) {
        this.made.push(call)
        out.push({ kind: 'tool_use', toolUseId: call.toolCallId, ...(call.name === 'ask_question' ? { name: 'AskUserQuestion', input: { questions: listOf(call) } } : toCard(call, this.cwd)) })
      }
      return out
    }
    const call = this.made.shift()
    if (!call) return []
    if (l.status === 'CANCELED') this.stopped = true
    return [toResult(resultIn(l, call), false)]
  }
}

/** A conversation as its record has it, for as long as somebody reads along. */
export class AgyFeed {
  private readonly tail: LogTail
  private readonly reader: LogReader
  private readonly file: string
  private readonly pollMs: number
  private readonly events: EventEnvelope[] = []
  private readonly listeners = new Set<(env: EventEnvelope) => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  /** which model answered last, as the record names it */
  model: string | null = null

  constructor(file: string, cwd: string, opts: { agent?: boolean; pollMs?: number } = {}) {
    this.file = file
    this.tail = new LogTail(file, 0)
    this.reader = new LogReader(cwd, opts.agent)
    this.pollMs = opts.pollMs ?? 400
  }

  get there(): boolean {
    return existsSync(this.file)
  }

  get lines(): number {
    return this.reader.lines
  }

  private look(): void {
    for (const l of this.tail.next()) {
      if (l.model) this.model = l.model
      for (const env of this.reader.read(l)) {
        this.events.push(env)
        for (const fn of this.listeners) fn(env)
      }
    }
  }

  async all(): Promise<EventEnvelope[]> {
    this.look()
    return [...this.events]
  }

  eventsAfter(after: number): EventEnvelope[] {
    return this.events.filter((e) => e.seq > after)
  }

  subscribe(fn: (env: EventEnvelope) => void): () => void {
    this.listeners.add(fn)
    this.timer ??= setInterval(() => this.look(), this.pollMs)
    this.timer.unref()
    return () => {
      this.listeners.delete(fn)
      if (this.listeners.size > 0 || !this.timer) return
      clearInterval(this.timer)
      this.timer = null
    }
  }
}

/** All of a record at once, with its last turn closed when nothing works on it any more. */
export function readRecord(file: string, cwd: string, over: boolean): { events: EventEnvelope[]; lines: number } {
  const reader = new LogReader(cwd)
  const events = new LogTail(file, 0).next().flatMap((l) => reader.read(l))
  return { events: over ? [...events, ...reader.close()] : events, lines: reader.lines }
}
