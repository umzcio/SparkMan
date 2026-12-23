import type { DeploymentCaller, DeploymentUse, DeploymentWork } from '../../src/api/types.ts'
import type { WorkOn } from '../../src/lib/deployment-work.ts'
import { directUsage } from '../gateway/stats.ts'
import type { GatewayDb, RequestRow } from '../gateway/store.ts'
import { connections } from './connections.ts'
import type { DeploymentManager } from './deployments.ts'
import { SLOT_MS, type EngineUsageRow } from './engine-usage.ts'
import type { JobStore } from './jobs.ts'

/**
 * Who and what uses each deployment. Whoever comes through the gateway has a key, and the key has a name. A job on this
 * host is matched by the connections it holds to a model server. SparkMan's own runs say which deployment they are on.
 * What an engine served beyond all that skipped the gateway: it can be counted, but nobody's name is on it.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** a job connected to another server for this long is done with the one before */
const MOVED_ON_MS = 10 * MINUTE
/** every open page asks every few seconds */
const FRESH_MS = 4_000

export interface UseHost {
  deployments: Pick<DeploymentManager, 'list' | 'servers' | 'engineUsage' | 'engineStats'>
  jobs: Pick<JobStore, 'list' | 'query'> | null
  /** what SparkMan itself is running, which no process of a job's shows */
  own(): WorkOn[]
}

const sum = (rows: EngineUsageRow[]) => rows.reduce((n, r) => n + r.requests, 0)

export class DeploymentUses {
  private host: UseHost
  private gw: GatewayDb
  private now: () => number
  private connections: typeof connections
  /** each running job's deployments, and when it was last seen connected to them */
  private seen = new Map<string, Map<string, number>>()
  /** when a gateway request to each deployment last ended */
  private called: Map<string, number>
  private latest: { at: number; use: Promise<DeploymentUse[]> } | null = null

  constructor(host: UseHost, gw: GatewayDb, opts: { now?: () => number; connections?: typeof connections } = {}) {
    this.host = host
    this.gw = gw
    this.now = opts.now ?? Date.now
    this.connections = opts.connections ?? connections
    this.called = gw.lastEnded()
  }

  /** Note which model servers the running jobs are connected to; between two requests a job may hold no connection. */
  watch(): void {
    // a full suite's job runs in this very process, which talks to every engine
    const running = (this.host.jobs?.list() ?? []).filter((j) => j.state === 'running' && j.pid !== process.pid)
    const servers = this.host.deployments.servers()
    const connected = this.connections(running.map((j) => j.pid))
    this.seen = new Map(
      running.map((j) => {
        const to = new Map(this.seen.get(j.id))
        for (const peer of connected.get(j.pid) ?? []) {
          const ids = servers.get(peer) ?? []
          // several models behind one port: it could be any of them
          if (ids.length === 1) to.set(ids[0], this.now())
        }
        return [j.id, to]
      }),
    )
  }

  /** running jobs per deployment: seen connected to it within the hour, and to no other for a while since */
  private jobsOn(deploymentId: string): string[] {
    return [...this.seen].flatMap(([job, to]) => {
      const at = to.get(deploymentId)
      return at !== undefined && this.now() - at < HOUR && Math.max(...to.values()) - at < MOVED_ON_MS ? [job] : []
    })
  }

  list(): Promise<DeploymentUse[]> {
    const at = this.now()
    if (!this.latest || at - this.latest.at >= FRESH_MS) this.latest = { at, use: this.read(at) }
    return this.latest.use
  }

  private async read(now: number): Promise<DeploymentUse[]> {
    const { engineUsage, engineStats } = this.host.deployments
    const from = Math.floor((now - HOUR) / SLOT_MS) * SLOT_MS
    const calls = this.gw.requestsEndedBetween(from, now + 1).filter((r) => r.deploymentId !== null)
    for (const r of calls) this.called.set(r.deploymentId!, Math.max(this.called.get(r.deploymentId!) ?? 0, r.ts + r.latencyMs))
    const served = engineUsage.rows(from, now + 1)
    const skipped = directUsage(served, calls)
    const names = this.gw.keyNames()
    const speeds = engineStats.lastHour(now)
    const jobs = await this.jobs()
    const own = this.host.own()

    return this.host.deployments.list().map((d) => {
      const mine = <T extends { deploymentId: string | null }>(rows: T[]) => rows.filter((r) => r.deploymentId === d.id)
      const through = mine(calls)
      const byEngine = sum(mine(served))
      const speed = speeds.get(d.id) ?? (d.tokensPerSecFrom === 'gateway' ? gatewaySpeed(through, now) : Array<null>(60).fill(null))
      return {
        deploymentId: d.id,
        work: [...mine(own).map((o) => o.work), ...this.jobsOn(d.id).flatMap((id) => jobs.get(id) ?? [])].sort((a, b) => a.startedAt - b.startedAt),
        callers: callers(through, names),
        direct: direct(mine(skipped), byEngine - through.length, now),
        requests: byEngine || through.length,
        lastUsedAt: Math.max(engineUsage.lastBusy(d.id) ?? 0, this.called.get(d.id) ?? 0) || null,
        speed: speed.map((v) => (v === null ? null : Math.round(v * 10) / 10)),
      }
    })
  }

  private async jobs(): Promise<Map<string, DeploymentWork>> {
    if (!this.host.jobs || ![...this.seen.values()].some((to) => to.size)) return new Map()
    const { running } = await this.host.jobs.query({ limit: 0 })
    return new Map(running.map((j) => [j.id, { kind: 'job', id: j.id, name: j.name, startedAt: j.startedAt, progress: j.progress ?? null, jobId: j.id }]))
  }
}

function callers(rows: RequestRow[], names: Map<string, string>): DeploymentCaller[] {
  const by = new Map<string, DeploymentCaller>()
  for (const r of rows) {
    if (!r.keyId) continue
    const c = by.get(r.keyId) ?? { keyId: r.keyId, name: names.get(r.keyId) ?? r.keyId, requests: 0, lastAt: 0 }
    by.set(r.keyId, { ...c, requests: c.requests + 1, lastAt: Math.max(c.lastAt, r.ts + r.latencyMs) })
  }
  return [...by.values()].sort((a, b) => b.lastAt - a.lastAt)
}

/**
 * Requests that skipped the gateway. The gateway writes one down a moment after its engine has counted it, and when a
 * new slot starts in between it looks like one of these; over the hour such pairs cancel out, so never more than `left`.
 */
function direct(slots: EngineUsageRow[], left: number, now: number): DeploymentUse['direct'] {
  const requests = Math.min(sum(slots), left)
  const last = slots.findLast((s) => s.requests > 0)
  return requests > 0 && last ? { requests, lastAt: Math.min(now, last.t + SLOT_MS) } : null
}

/** for an engine without a counter: the replies the gateway finished in each minute */
function gatewaySpeed(rows: RequestRow[], now: number): number[] {
  const line = Array<number>(60).fill(0)
  for (const r of rows) {
    const i = 59 - (Math.floor(now / MINUTE) - Math.floor((r.ts + r.latencyMs) / MINUTE))
    if (i >= 0) line[i] += r.completionTokens / 60
  }
  return line
}
