import type { Deployment, DeploymentHistory, DeploymentStatus, Engine, Launcher, LauncherState, ModelCap, TimeRange } from '../../src/api/types.ts'
import { publicId } from '../../src/lib/model-names.ts'
import { decodeSpeeds } from '../gateway/stats.ts'
import type { GatewayDb, RouteTable, RouteTarget } from '../gateway/store.ts'
import type { FleetDb } from './db.ts'
import type { EngineKeys } from './engine-keys.ts'
import { generatedTokens, parseMetrics, TokenCounters } from './engine-metrics.ts'
import { EngineStats, readEngine } from './engine-stats.ts'
import { engineCounts, EngineUsage } from './engine-usage.ts'
import { LauncherManager } from './launchers.ts'
import type { ModelDeployer } from '../models/deploy.ts'

/** What the deployment manager needs from the fleet service. */
export interface DeployHost {
  /** `reported`: whether the node has sent a sample since SparkMan started (false right after a restart) */
  nodes(): { id: string; ip: string; status: string; drained: boolean; memoryGB: number; memUsedGB: number | null; reported?: boolean }[]
  /** ConnectX-7 groups from the site config, head first */
  groups(): { id: string; nodeIds: string[] }[]
  sh(id: string, command: string, opts?: { timeoutMs?: number; input?: string }): Promise<{ code: number; stdout: string }>
  activity(text: string, nodeId: string | null): void
  changed(topic: 'deployments' | 'nodes' | 'activity'): void
  /** every server and its engine has just been read again */
  refreshed?(): void
  /** in words, when one of these nodes ended a model for lack of memory since then */
  memoryStop?(nodeIds: string[], since: number): string | null
}

interface Discovered {
  dep: Deployment
  routes: { name: string; target: RouteTarget }[]
}

const PROBE_MS = 2500
/** unified memory in use above which a group member counts as holding part of a model */
const LOADED_GB = 20
/** Ollama has no token counter, and llama-swap's would mix every model it fronts */
const hasCounter = (engine: string) => engine !== 'Ollama' && engine !== 'llama-swap'
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-|-$/g, '')

/** after a SparkMan start, how long a node that hasn't reported yet keeps its routes */
const STARTUP_GRACE_MS = 60_000

export class DeploymentManager {
  private host: DeployHost
  private gw: GatewayDb
  private now: () => number
  private fetch: typeof fetch
  private discovered: Discovered[] = []
  private firstSeen = new Map<string, number>()
  private timer: NodeJS.Timeout | null = null
  private readonly startedAt: number
  private rates: () => Map<string, { tokensPerSec: number; requestsPerSec: number }>
  /** generated tokens/s as the engines count them, so traffic that skips the gateway shows too */
  private counters = new TokenCounters()
  /** prompt / cached / generated tokens and requests per minute as the engines count them (the Usage page) */
  readonly engineUsage: EngineUsage
  /** each engine's queue, KV cache, rates and failures over time (the deployment pages) */
  readonly engineStats: EngineStats
  /** single-request generation speed per deployment, from recent gateway requests */
  private speeds = new Map<string, number>()
  /** models the user's own scripts start (any engine, any number of nodes) */
  readonly launchers: LauncherManager

  constructor(host: DeployHost, db: FleetDb, gw: GatewayDb, opts: { now?: () => number; fetch?: typeof fetch; rates?: DeploymentManager['rates']; deployer?: ModelDeployer | null; keys?: EngineKeys | null } = {}) {
    this.host = host
    this.gw = gw
    this.now = opts.now ?? Date.now
    this.startedAt = this.now()
    this.fetch = opts.fetch ?? fetch
    this.rates = opts.rates ?? (() => new Map())
    this.engineUsage = new EngineUsage(db.db)
    this.engineStats = new EngineStats(db.db)
    this.launchers = new LauncherManager(host, db, { now: this.now, fetch: this.fetch, deployer: opts.deployer ?? null, keys: opts.keys ?? null })
  }

  start(): void {
    // unattended: a failed refresh is logged and retried on the next tick, never an unhandled rejection
    const refresh = () => this.refresh().catch((err: unknown) => console.error(`deployments: refresh failed: ${(err as Error).message}`))
    void refresh()
    this.timer = setInterval(() => void refresh(), 15_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  private async getJson(url: string): Promise<unknown> {
    const res = await this.fetch(url, { signal: AbortSignal.timeout(PROBE_MS) })
    if (!res.ok) throw new Error(`${res.status}`)
    return res.json()
  }

  /**
   * The nodes a model served from `nodeId` spans: the head's ConnectX-7 group, minus members that hold no
   * model weights (a pair whose other half is idle isn't serving a tensor-parallel model).
   */
  private groupOf(nodeId: string, engine: Engine): string[] {
    // a launcher on this head says exactly which nodes it occupies
    const l = this.launchers.holding(nodeId)
    if (l?.nodeIds[0] === nodeId) return l.nodeIds
    const group = this.host.groups().find((g) => g.nodeIds[0] === nodeId)
    if (!group || engine === 'Ollama') return [nodeId]
    const nodes = this.host.nodes()
    return group.nodeIds.filter((id) => id === nodeId || (nodes.find((n) => n.id === id)?.memUsedGB ?? 0) > LOADED_GB)
  }

  private shown = new Map<string, { caps: ModelCap[]; contextLength: number; embedding: boolean }>()

  /** What Ollama says a model can do (tools, thinking, vision, embedding) and its context; once per digest. */
  private async ollamaShow(base: string, name: string, digest: string): Promise<{ caps: ModelCap[]; contextLength: number; embedding: boolean }> {
    const key = `${base}|${name}|${digest}`
    const hit = this.shown.get(key)
    if (hit) return hit
    const res = await this.fetch(`${base}/api/show`, { method: 'POST', body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(PROBE_MS) }).catch(() => null)
    const j = res?.ok ? ((await res.json().catch(() => null)) as { capabilities?: string[]; model_info?: Record<string, unknown> } | null) : null
    if (!j) return { caps: ['tools'], contextLength: 0, embedding: /embed/i.test(name) }
    const has = (c: string) => j.capabilities?.includes(c) ?? false
    const ctx = Object.entries(j.model_info ?? {}).find(([k]) => k.endsWith('.context_length'))?.[1]
    const info = {
      caps: [...(has('tools') ? ['tools' as const] : []), ...(has('thinking') ? ['thinking' as const] : []), ...(has('vision') ? ['images' as const] : [])],
      contextLength: typeof ctx === 'number' ? ctx : 0,
      embedding: has('embedding') && !has('completion'),
    }
    this.shown.set(key, info)
    return info
  }

  /** One node's model servers, except on `skip` (ports a launcher answers for: it polls them itself, with its key). */
  private async probe(node: { id: string; ip: string; memUsedGB: number | null }, skip: Set<number> = new Set()): Promise<Discovered[]> {
    const out: Discovered[] = []
    const base = (port: number) => `http://${node.ip}:${port}`
    const make = (engine: Engine, port: number, name: string, status: DeploymentStatus, extra: Partial<Deployment> = {}, upstream = name): Discovered => {
      const id = `${slug(engine)}-${node.id}-${slug(name)}`
      if (!this.firstSeen.has(id)) this.firstSeen.set(id, this.now())
      const nodeIds = this.groupOf(node.id, engine)
      return {
        dep: {
          id, model: name, displayName: name, engine, quant: '', replicas: [{ id: `${id}-r0`, nodeIds }], status, contextLength: 0, port,
          memoryGBPerNode: Math.round(node.memUsedGB ?? 0), createdAt: this.firstSeen.get(id)!, tokensPerSec: 0, requestsPerSec: 0, ...extra,
        },
        routes: [{ name, target: { deploymentId: id, engine, baseUrl: `${base(port)}/v1`, nodeIds, upstreamModel: upstream, contextLength: extra.contextLength ?? 0 } }],
      }
    }
    // llama-swap fronts its engines: every configured model is routable (it loads on demand); loaded ones are deployments
    const swap = skip.has(9090) ? null : ((await this.getJson(`${base(9090)}/v1/models`).catch(() => null)) as { data?: { id: string }[] } | null)
    if (swap?.data) {
      const running = (await this.getJson(`${base(9090)}/running`).catch(() => null)) as { running?: { model: string; state: string }[] } | null
      const state = new Map((running?.running ?? []).map((r) => [r.model, r.state]))
      for (const m of swap.data) {
        const ready = state.get(m.id) === 'ready'
        // a loaded model's engine may report its context (vLLM does; TensorFold doesn't)
        const up = ready ? ((await this.getJson(`${base(9090)}/upstream/${encodeURIComponent(m.id)}/v1/models`).catch(() => null)) as { data?: { max_model_len?: number }[] } | null) : null
        out.push(make('llama-swap', 9090, m.id, ready ? 'serving' : state.has(m.id) ? 'loading' : 'stopped', { contextLength: up?.data?.[0]?.max_model_len ?? 0 }))
      }
      return out
    }
    const ollama = skip.has(11434) ? null : ((await this.getJson(`${base(11434)}/api/tags`).catch(() => null)) as { models?: { name: string; digest?: string; details?: { quantization_level?: string } }[] } | null)
    for (const m of ollama?.models ?? []) {
      const show = await this.ollamaShow(base(11434), m.name, m.digest ?? '')
      const d = make('Ollama', 11434, m.name, 'serving', { quant: m.details?.quantization_level ?? '', contextLength: show.contextLength })
      Object.assign(d.routes[0].target, { caps: show.caps, embedding: show.embedding })
      out.push(d)
    }
    for (const [engine, port] of [['vLLM', 8000], ['SGLang', 30000], ['TensorFold', 8888]] as [Engine, number][]) {
      if (skip.has(port)) continue
      const v = (await this.getJson(`${base(port)}/v1/models`).catch(() => null)) as { data?: { id: string; max_model_len?: number }[] } | null
      for (const m of v?.data ?? []) out.push(make(engine, port, m.id, 'serving', { contextLength: m.max_model_len ?? 0 }))
    }
    return out
  }

  /** Probe every node, refresh the launchers, and publish the gateway's route table. */
  async refresh(): Promise<void> {
    const nodes = this.host.nodes().filter((n) => n.status === 'online' || n.status === 'degraded')
    await this.launchers.refresh().catch(() => {})
    const launched = this.launchers.active()
    // a launcher's own server is reported (and routed) once, as the launcher
    const ownedByLauncher = (nodeId: string, d: Discovered) =>
      launched.some((l) => l.nodeIds[0] === nodeId && (d.dep.port === l.port || l.models.includes(d.dep.model)))
    // ports a launcher answers for are its own to poll (with its engine key, if it has one)
    const held = (nodeId: string) => new Set(launched.filter((l) => l.nodeIds[0] === nodeId).map((l) => l.port))
    this.discovered = (await Promise.all(nodes.map((n) => this.probe(n, held(n.id)).then((ds) => ds.filter((d) => !ownedByLauncher(n.id, d))).catch(() => [])))).flat()
    this.publishRoutes()
    await this.sampleEngines()
    this.speeds = decodeSpeeds(this.gw, this.now())
    this.host.changed('deployments')
    this.host.refreshed?.()
  }

  /**
   * Republish the routes from what's already known, synchronously: a drained node is out of the gateway's table
   * before the drain call returns (the gateway reads the table on every request), not at the next refresh.
   */
  republish(): void {
    this.publishRoutes()
    this.host.changed('deployments')
  }

  /** what a request to a deployment's server carries: a launcher's engine key when it uses one, nothing otherwise */
  engineAuth(deploymentId: string): Record<string, string> {
    const key = this.engineKeyOf(deploymentId)
    return key ? { authorization: `Bearer ${key}` } : {}
  }

  engineKeyOf(deploymentId: string): string | null {
    const l = this.launchers.list().find((x) => x.id === deploymentId)
    return l ? this.launchers.engineKeyOf(l) : null
  }

  /** Every model being served and where, drained nodes' included. */
  private targets(): { name: string; target: RouteTarget }[] {
    const out = this.discovered.flatMap((d) => d.routes)
    for (const l of this.launchers.active()) {
      if (l.state !== 'serving') continue
      const head = this.host.nodes().find((n) => n.id === l.nodeIds[0])
      if (head) for (const model of l.models) out.push({ name: model, target: { deploymentId: l.id, engine: l.engine, baseUrl: `http://${head.ip}:${l.port}/v1`, nodeIds: l.nodeIds, upstreamModel: model, contextLength: l.contextLength, maxOutput: l.maxOutput, caps: l.caps, label: l.name } })
    }
    return out
  }

  /**
   * The public name of each launcher that has a title and holds it, by launcher id. A name is one build: of several with
   * the same title the one that started first has it, along with other copies of the same build; the rest, and one whose
   * title is the name of another server's model, keep the engine's own name.
   */
  private publicNames(targets: { name: string; target: RouteTarget }[]): Map<string, { id: string; title: string; build: string }> {
    const own = new Map<string, Set<string>>()
    for (const { name, target } of targets) own.set(name, (own.get(name) ?? new Set()).add(target.deploymentId))
    const holds = new Map<string, string>()
    const out = new Map<string, { id: string; title: string; build: string }>()
    // a launcher in front of several models has no one name for them
    const titled = this.launchers.active().filter((l) => l.title && l.state === 'serving' && l.models.length === 1)
    for (const l of titled.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.id.localeCompare(b.id))) {
      const id = publicId(l.title!)
      const model = l.models[0]
      if (id !== model && own.has(id)) continue
      if ((holds.get(id) ?? model) !== model) continue
      holds.set(id, model)
      out.set(l.id, { id, title: l.title!, build: l.build ?? '' })
    }
    return out
  }

  /** Each server's "address:port" and the deployments behind it: more than one where a port fronts several loaded models. */
  servers(): Map<string, string[]> {
    const unloaded = new Set(this.discovered.filter((d) => d.dep.status === 'stopped').map((d) => d.dep.id))
    const out = new Map<string, string[]>()
    for (const { target: t } of this.targets()) {
      const at = new URL(t.baseUrl).host
      const ids = out.get(at) ?? []
      if (!unloaded.has(t.deploymentId) && !ids.includes(t.deploymentId)) out.set(at, [...ids, t.deploymentId])
    }
    return out
  }

  /** Read each serving engine's /metrics once (a launcher serving several models is one server). */
  private async sampleEngines(): Promise<void> {
    const servers = new Map<string, { url: string; model: string }>()
    for (const { name, target: t } of this.targets()) {
      if (hasCounter(t.engine) && !servers.has(t.deploymentId)) servers.set(t.deploymentId, { url: t.baseUrl.replace(/\/v1$/, '') + '/metrics', model: name })
    }
    const ids = new Set(servers.keys())
    this.counters.keep(ids)
    this.engineUsage.keep(ids)
    this.engineStats.keep(ids)
    const t = this.now()
    await Promise.all(
      [...servers].map(async ([id, { url, model }]) => {
        const res = await this.fetch(url, { headers: this.engineAuth(id), signal: AbortSignal.timeout(PROBE_MS) }).catch(() => null)
        const text = res?.ok ? await res.text().catch(() => null) : null
        const m = text === null ? null : parseMetrics(text)
        // one that answers without metrics has no counter; one that doesn't answer may again next time
        this.counters.record(id, t, m ? generatedTokens(m) : res && res.status < 500 && !res.ok ? null : undefined)
        this.engineUsage.record(id, model, t, m && engineCounts(m))
        this.engineStats.record(id, t, m && readEngine(m))
      }),
    )
  }

  private publishRoutes(): void {
    // just after SparkMan starts no node has reported yet: one that hasn't is not down, or the first table routes nothing
    const settling = this.now() - this.startedAt < STARTUP_GRACE_MS
    const drained = new Set(this.host.nodes().filter((n) => n.drained || (n.status !== 'online' && n.status !== 'degraded' && !(settling && n.reported === false))).map((n) => n.id))
    // no prototype: an engine reporting a model called `constructor` or `__proto__` is just a name
    const models: RouteTable['models'] = Object.create(null) as RouteTable['models']
    const targets = this.targets()
    const names = this.publicNames(targets)
    for (const { name, target } of targets) {
      if (target.nodeIds.some((id) => drained.has(id))) continue
      const pub = names.get(target.deploymentId)
      const t: RouteTarget = pub ? { ...target, label: pub.title, ...(pub.build ? { build: pub.build } : {}), listedAs: pub.id } : target
      // the engine's own name goes on answering: scripts, limited keys and saved settings have it
      for (const id of new Set([name, pub?.id ?? name])) (models[id] ??= []).push(t)
    }
    this.gw.setRoutes({ updatedAt: this.now(), models })
  }

  list(): Deployment[] {
    const rates = this.rates()
    const withRates = (d: Deployment): Deployment => {
      const engine = this.counters.rate(d.id)
      const now = this.engineStats.latest(d.id)
      return {
        ...d, tokensPerSec: engine ?? rates.get(d.id)?.tokensPerSec ?? 0,
        tokensPerSecFrom: engine !== null ? 'engine' : hasCounter(d.engine) && this.counters.pending(d.id, this.now()) ? 'pending' : 'gateway',
        requestsPerSec: rates.get(d.id)?.requestsPerSec ?? 0, decodeTokensPerSec: this.speeds.get(d.id) ?? null,
        running: now?.running ?? null, waiting: now?.waiting ?? null, background: now?.background ?? null, kvPct: now?.kv == null ? null : now.kv * 100,
      }
    }
    const mem = new Map(this.host.nodes().map((n) => [n.id, n.memUsedGB ?? 0]))
    const names = this.publicNames(this.targets())
    const launched = this.launchers.active().map((l) => launcherDeployment(l, l.startedAt ?? this.now(), Math.round(mem.get(l.nodeIds[0]) ?? 0), names.get(l.id)?.id))
    // llama-swap's unloaded models are routable but not deployments
    const found = this.discovered.map((d) => d.dep).filter((d) => d.status !== 'stopped')
    return [...found.map((d) => (d.engine === 'llama-swap' ? d : { ...d, stoppable: false })), ...launched].map(withRates)
  }

  /** A deployment's history as its engine reported it; an id with none (or an engine that says nothing) has empty points. */
  history(id: string, range: TimeRange): DeploymentHistory {
    return this.engineStats.history(id, range, this.now())
  }

  /** The deployment (and group) a node belongs to, for the node cards. */
  nodeDeployment(nodeId: string): { deploymentId: string | null; groupId: string | null } {
    const on = this.list().filter((x) => x.replicas.some((r) => r.nodeIds.includes(nodeId)))
    // the model that holds the node, ahead of an Ollama sharing it
    const d = on.find((x) => x.engine !== 'Ollama') ?? on[0]
    if (!d) return { deploymentId: null, groupId: null }
    const replica = d.replicas.find((r) => r.nodeIds.includes(nodeId))!
    return { deploymentId: d.id, groupId: replica.nodeIds.length > 1 ? replica.id : null }
  }

  /** nodes that deployments other than launcher `id` hold, and what they serve */
  private heldBy(id: string): Map<string, string> {
    const others = new Map<string, string>()
    // Ollama loads on demand and unloads when idle, so it shares a node instead of holding it
    for (const d of this.list()) if (d.launcherId !== id && d.engine !== 'Ollama') for (const r of d.replicas) for (const n of r.nodeIds) others.set(n, d.model)
    return others
  }

  /** Copy and check a launcher's library model on its nodes, without starting it. */
  deployLauncherModel(id: string): Launcher {
    const l = this.launchers.deployModel(id, this.heldBy(id))
    void this.refresh()
    return l
  }

  /** Start a launcher, unless one of its nodes serves something else. */
  async startLauncher(id: string): Promise<Launcher> {
    const others = this.heldBy(id)
    const l = await this.launchers.start(id, others)
    void this.refresh()
    return l
  }

  async stopDeployment(id: string): Promise<void> {
    if (this.launchers.list().some((l) => l.id === id)) {
      await this.launchers.stop(id)
      this.host.changed('nodes')
      return
    }
    const d = this.discovered.find((x) => x.dep.id === id)
    if (!d) throw new Error('Deployment not found')
    if (d.dep.engine !== 'llama-swap') throw new Error(`${d.dep.engine} deployments are managed on the node itself`)
    const head = this.host.nodes().find((n) => n.id === d.dep.replicas[0].nodeIds[0])
    if (!head) throw new Error('Head node not found')
    const res = await this.fetch(`http://${head.ip}:9090/unload`, { signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`llama-swap refused to unload (${res.status})`)
    this.host.activity(`Unloaded ${d.dep.model} from llama-swap on ${head.id}`, head.id)
    await this.refresh()
    this.host.changed('nodes')
  }
}

const LAUNCHER_STATUS: Record<LauncherState, DeploymentStatus> = {
  idle: 'stopped', deploying: 'loading', starting: 'loading', serving: 'serving', down: 'degraded', stopping: 'stopped', failed: 'degraded',
}

/** A launcher that holds its nodes, as a deployment row. */
function launcherDeployment(l: Launcher, createdAt: number, memoryGBPerNode: number, gatewayName?: string): Deployment {
  return {
    id: l.id, model: l.models[0] ?? l.name, displayName: l.name, engine: l.engine, quant: '', replicas: [{ id: `${l.id}-r0`, nodeIds: l.nodeIds }],
    status: LAUNCHER_STATUS[l.state], contextLength: l.contextLength, port: l.port, memoryGBPerNode, createdAt, tokensPerSec: 0, requestsPerSec: 0, launcherId: l.id,
    ...(l.title ? { title: l.title } : {}), ...(l.build ? { build: l.build } : {}), ...(l.version ? { version: l.version } : {}), ...(gatewayName && gatewayName !== l.models[0] ? { gatewayName } : {}),
  }
}
