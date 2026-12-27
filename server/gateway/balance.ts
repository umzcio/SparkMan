import { createHash } from 'node:crypto'
import { parseMetrics } from '../fleet/engine-metrics.ts'
import { readEngine } from '../fleet/engine-stats.ts'
import type { RouteTarget } from './store.ts'

/** what a server said about itself; requests that didn't come through the gateway are in it too */
interface Reading {
  at: number
  /** requests it works on, and those that wait for a place */
  open: number
  /** a request sent there now would have to wait */
  full: boolean
}

export interface BalanceOptions {
  now?: () => number
  fetch?: typeof fetch
  engineAuth?: (deploymentId: string) => Record<string, string>
  /** how long a server may take to say how busy it is before the request goes on without it */
  askMs?: number
}

/** a burst of requests asks a server once */
const FRESH_MS = 1000
/** so many conversations are remembered, the latest ones */
const REMEMBERED = 5000

/** Which copy of a model a request goes to: the freest one, and for a conversation the one that has already read it. */
export class Balance {
  private now: () => number
  private fetch: typeof fetch
  /** when each request that is still open was sent, by server */
  private sent = new Map<string, number[]>()
  private asked = new Map<string, { at: number; done: Promise<void> }>()
  /** each server's last answer; null: it didn't say */
  private said = new Map<string, Reading | null>()
  /** conversation → the server it was last sent to */
  private homes = new Map<string, string>()
  private opts: BalanceOptions

  constructor(opts: BalanceOptions = {}) {
    this.opts = opts
    this.now = opts.now ?? Date.now
    this.fetch = opts.fetch ?? fetch
  }

  /** Asks the copies how busy they are, when there is a choice. */
  async look(targets: RouteTarget[]): Promise<void> {
    if (targets.length > 1) await Promise.all(targets.map((t) => this.ask(t)))
  }

  /** The copies in the order to try them. `open` follows at once: with anything awaited in between, a burst goes to one copy. */
  order(targets: RouteTarget[], talk: Conversation | null): RouteTarget[] {
    if (targets.length < 2) return targets
    const load = targets.map((t) => {
      const [r, own] = [this.said.get(t.baseUrl) ?? null, this.sent.get(t.baseUrl) ?? []]
      // what went there since it was asked isn't in its answer; of one that says nothing, only the gateway's own are known
      return r ? { t, rank: r.full ? 2 : 0, open: r.open + own.filter((at) => at >= r.at).length } : { t, rank: 1, open: own.length }
    })
    load.sort((a, b) => a.rank - b.rank || a.open - b.open)
    const best = load[0]
    const home = talk?.goesOn ? load.findIndex((x) => x.t.baseUrl === this.homes.get(talk.id)) : -1
    // elsewhere the whole conversation would have to be read again: it only moves when it would have to wait, or can't be told
    if (home > 0 && (load[home].rank === 0 || (load[home].rank === best.rank && (best.rank === 2 || load[home].open <= best.open)))) load.unshift(...load.splice(home, 1))
    return load.map((x) => x.t)
  }

  /** A request goes to this server now; call what this returns once it is over. */
  open(target: RouteTarget, talk: Conversation | null): () => void {
    const at = this.now()
    this.sent.set(target.baseUrl, [...(this.sent.get(target.baseUrl) ?? []), at])
    if (talk) {
      this.homes.delete(talk.id)
      this.homes.set(talk.id, target.baseUrl)
      if (this.homes.size > REMEMBERED) this.homes.delete(this.homes.keys().next().value!)
    }
    let over = false
    return () => {
      if (over) return
      over = true
      const left = [...(this.sent.get(target.baseUrl) ?? [])]
      left.splice(left.indexOf(at), 1)
      if (left.length) this.sent.set(target.baseUrl, left)
      else this.sent.delete(target.baseUrl)
    }
  }

  private ask(t: RouteTarget): Promise<void> {
    const last = this.asked.get(t.baseUrl)
    const at = this.now()
    if (last && at - last.at < FRESH_MS) return last.done
    const done = this.read(t, at).catch(() => null).then((r) => void this.said.set(t.baseUrl, r))
    this.asked.set(t.baseUrl, { at, done })
    return done
  }

  private async read(t: RouteTarget, at: number): Promise<Reading | null> {
    const res = await this.fetch(`${t.baseUrl.replace(/\/v1$/, '')}/metrics`, { headers: this.opts.engineAuth?.(t.deploymentId) ?? {}, signal: AbortSignal.timeout(this.opts.askMs ?? 300) })
    if (!res.ok) return null
    const m = parseMetrics(await res.text())
    const e = readEngine(m)
    if (!e || e.running === null) return null
    const [waiting, places] = [e.waiting ?? 0, m.get('tensorfold:lanes')]
    return { at, open: e.running + waiting, full: waiting > 0 || (places !== undefined && places > 0 && e.running >= places) }
  }
}

export interface Conversation {
  id: string
  /** something was answered in it before: a server has read it already */
  goesOn: boolean
}

/** Which conversation a request belongs to: the same key and model, and the same beginning up to its first question (without the cache marks that move on with every turn). */
export function conversationOf(keyId: string, model: string, body: Record<string, unknown>): Conversation | null {
  const said = Array.isArray(body.messages) ? body.messages : Array.isArray(body.input) ? body.input : null
  if (!said) return null
  const role = (m: unknown) => (m as { role?: unknown } | null)?.role
  const first = said.findIndex((m) => role(m) === 'user')
  if (first < 0) return null
  const id = createHash('sha256').update(JSON.stringify([keyId, model, body.system ?? body.instructions ?? null, said.slice(0, first + 1)], (k, v: unknown) => (k === 'cache_control' ? undefined : v))).digest('base64url')
  return { id, goesOn: said.length > first + 1 }
}
