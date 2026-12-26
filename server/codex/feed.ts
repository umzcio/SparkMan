import type { EventEnvelope, AgentEvent } from '../../src/host-sessions/protocol.ts'
import type { CodexHost } from './host.ts'
import { endOf, eventsOf, listItems, listTurns, nameOf, newContext } from './past-items.ts'
import type { Turn } from './types.ts'

/** A thread that isn't a session here, for as long as somebody reads along: Codex's service knows them all, also those that run without it. */
export class CodexFeed {
  model: string | null = null
  private readonly host: CodexHost
  private readonly threadId: string
  private readonly up: () => boolean
  private readonly pollMs: number
  private readonly events: EventEnvelope[] = []
  private readonly listeners = new Set<(env: EventEnvelope) => void>()
  private readonly done = new Set<string>()
  private readonly ended = new Set<string>()
  private readonly ctx = newContext()
  private seq = 0
  private lastTurn: string | null = null
  private lastAt = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private looking: Promise<void> | null = null

  /** `up`: something may still be at work on it */
  constructor(host: CodexHost, threadId: string, up: () => boolean, pollMs = 1000) {
    this.host = host
    this.threadId = threadId
    this.up = up
    this.pollMs = pollMs
  }

  private add(event: AgentEvent, ts: number): void {
    const env: EventEnvelope = { seq: ++this.seq, ts, event }
    this.events.push(env)
    for (const fn of this.listeners) fn(env)
  }

  private end(turn: Turn | undefined): void {
    if (!turn || this.ended.has(turn.id)) return
    // Codex calls one that another program works on interrupted, but it has no end yet
    const open = turn.status === 'inProgress' || (turn.status === 'interrupted' && !turn.completedAt)
    if (open && this.up()) return
    this.ended.add(turn.id)
    for (const ev of endOf(this.threadId, open ? { ...turn, status: 'interrupted' } : turn, this.ctx)) this.add(ev, turn.completedAt ? turn.completedAt * 1000 : this.lastAt)
  }

  private async read(): Promise<void> {
    const turns = await listTurns(this.host, this.threadId)
    const turnOf = (id: string | null) => turns.find((t) => t.id === id)
    const fresh = await listItems(this.host, this.threadId, (i) => !this.done.has(nameOf(i.item)))
    for (const entry of fresh) {
      if (this.lastTurn !== entry.turnId) this.end(turnOf(this.lastTurn))
      this.lastTurn = entry.turnId
      if (entry.completedAtMs) this.done.add(nameOf(entry.item))
      else if (this.ctx.started.has(entry.item.id)) continue
      this.lastAt = entry.completedAtMs ?? entry.startedAtMs ?? this.lastAt
      for (const ev of eventsOf(entry, this.ctx)) this.add(ev, this.lastAt)
    }
    this.end(turnOf(this.lastTurn))
  }

  /** One look at a time. */
  look(): Promise<void> {
    this.looking ??= this.read().finally(() => (this.looking = null))
    return this.looking
  }

  async all(): Promise<EventEnvelope[]> {
    await this.look()
    return [...this.events]
  }

  eventsAfter(after: number): EventEnvelope[] {
    return this.events.filter((e) => e.seq > after)
  }

  subscribe(fn: (env: EventEnvelope) => void): () => void {
    this.listeners.add(fn)
    this.timer ??= setInterval(() => void this.look().catch(() => undefined), this.pollMs)
    this.timer.unref()
    return () => {
      this.listeners.delete(fn)
      if (this.listeners.size > 0 || !this.timer) return
      clearInterval(this.timer)
      this.timer = null
    }
  }
}
