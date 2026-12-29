import type { AgentEvent, EventEnvelope } from '../../src/host-sessions/protocol.ts'

/** A conversation that can be followed. */
export interface Followed {
  eventsAfter(after: number): EventEnvelope[]
  subscribe(fn: (env: EventEnvelope) => void, ended?: () => void): () => void
}

/** The same conversation, with something that isn't written down in it: how that stands right now, and whenever it changes. */
export function beside(source: Followed, after: number, more: { now: () => AgentEvent; watch: (fn: (e: AgentEvent) => void) => () => void }): Followed {
  // the browser goes on from the last number it was sent
  let seq = after
  const seen = (env: EventEnvelope) => {
    seq = Math.max(seq, env.seq)
    return env
  }
  const wrap = (event: AgentEvent): EventEnvelope => ({ seq, ts: Date.now(), event })
  return {
    eventsAfter: (from) => {
      const events = source.eventsAfter(from).map(seen)
      return [...events, wrap(more.now())]
    },
    subscribe: (fn, ended) => {
      const off = [more.watch((e) => fn(wrap(e))), source.subscribe((env) => fn(seen(env)), ended)]
      return () => off.forEach((f) => f())
    },
  }
}
