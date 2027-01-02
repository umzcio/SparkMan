import type { Deployment, DeploymentUse, FleetNode, Launcher, LauncherState } from '@/api/types'
import { formatDuration } from '@/lib/format'
import { makerOf } from '@/lib/model-names'

/** a model on the fleet, with the launcher that started it when one did */
export interface Up {
  d: Deployment
  l: Launcher | null
  nodeIds: string[]
}

/** A launcher's name without what follows in brackets: people put the engine and the nodes there, which the page shows anyway. */
export const baseName = (name: string): string => name.replace(/\s*\(.*$/, '').trim() || name

/** what people call what a launcher serves: its title, or its name when it has none */
export const titleOf = (l: Launcher): string => l.title || baseName(l.name)

export const nameOf = ({ d, l }: Up): string => (l ? titleOf(l) : baseName(d.displayName))

/** Who made its model: as its launcher says, else told from the library folder (the surest) and the names. */
export const makerFor = (l: Launcher | null | undefined, d?: Deployment): string | null => l?.maker || makerOf(l?.model?.key.split('__')[0], l?.title, l?.name, d?.model)

export type UpState = Exclude<LauncherState, 'idle'>

/** The launcher says it best ("copying", "failed"); a server started without one has only its status. */
export function stateOf({ d, l }: Up): UpState {
  if (l && l.state !== 'idle') return l.state
  return d.status === 'serving' ? 'serving' : d.status === 'degraded' ? 'down' : d.status === 'stopped' ? 'stopping' : 'starting'
}

const STATE_WORD: Record<UpState, string> = { deploying: 'Copying its model', starting: 'Starting', serving: 'Serving', down: 'Down', stopping: 'Stopping', failed: 'Failed' }

/** its state in a word; a server with several copies can be half down */
export const stateWord = (u: Up): string => (!u.l && stateOf(u) === 'down' ? 'Degraded' : STATE_WORD[stateOf(u)])

/** what keeps a launcher off a node; `hard` = SparkMan refuses, otherwise it may still fit */
export type Block =
  | { kind: 'model'; hard: true; up: Up }
  | { kind: 'offline' | 'rebooting' | 'maintenance' | 'drained' | 'unknown'; hard: true }
  | { kind: 'shared'; hard: false; up: Up }
  | { kind: 'busy'; hard: false }

/** What an idle node uses is far below this share of its memory; above it, something runs there. */
const BUSY_SHARE = 0.15

export interface Fleet {
  nodes: Map<string, FleetNode>
  up: Up[]
  /** null = free */
  block(nodeId: string): Block | null
}

export function fleetOf(nodes: FleetNode[], deployments: Deployment[], launchers: Launcher[]): Fleet {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const up = deployments.filter((d) => d.status !== 'stopped').map((d): Up => ({ d, l: launchers.find((l) => l.id === d.launcherId) ?? null, nodeIds: d.replicas.flatMap((r) => r.nodeIds) }))
  const block = (id: string): Block | null => {
    const n = byId.get(id)
    const on = up.filter((u) => u.nodeIds.includes(id))
    // Ollama loads on demand and unloads when idle, so it shares a node instead of holding it
    const holds = on.find((u) => u.d.engine !== 'Ollama')
    if (holds) return { kind: 'model', hard: true, up: holds }
    if (!n) return { kind: 'unknown', hard: true }
    if (n.status === 'offline' || n.status === 'rebooting') return { kind: n.status, hard: true }
    // maintenance drains it too
    if (n.maintenance) return { kind: 'maintenance', hard: true }
    if (n.drained) return { kind: 'drained', hard: true }
    if (on.length) return { kind: 'shared', hard: false, up: on[0] }
    return n.live && n.live.memUsedGB > BUSY_SHARE * n.memoryGB ? { kind: 'busy', hard: false } : null
  }
  const blocks = new Map(nodes.map((n) => [n.id, block(n.id)]))
  return { nodes: byId, up, block: (id) => (blocks.has(id) ? blocks.get(id)! : block(id)) }
}

export const canStart = (l: Launcher, fleet: Fleet): boolean => l.nodeIds.every((id) => fleet.block(id) === null)

/** nothing SparkMan would refuse for, but something is there: worth asking first */
export const mayStart = (l: Launcher, fleet: Fleet): boolean => !canStart(l, fleet) && l.nodeIds.every((id) => !fleet.block(id)?.hard)

/** "a", "a and b", "a, b and c" */
export const listed = (ids: string[]): string => (ids.length < 2 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`)

const AWAY: Record<Exclude<Block['kind'], 'model' | 'shared' | 'busy'>, string> = {
  offline: 'Offline', rebooting: 'Rebooting', drained: 'Drained', unknown: 'Not in the fleet', maintenance: 'In maintenance',
}

/** What keeps a setup from starting: `by` = the models on its nodes, else the state those are in. */
export function inTheWay(places: Launcher[], fleet: Fleet): { by: string } | { state: string } {
  const blocks = places.flatMap((l) => l.nodeIds.flatMap((id) => fleet.block(id) ?? []))
  const ups = [...new Set(blocks.flatMap((b) => ('up' in b ? [b.up] : [])))]
  if (ups.length) return { by: nameOf(ups[0]) + (ups.length > 1 ? ` + ${ups.length - 1} more` : '') }
  const states = [...new Set(blocks.flatMap((b) => (b.kind in AWAY ? [AWAY[b.kind as keyof typeof AWAY]] : [])))]
  return { state: states.join(', ') || 'Busy' }
}

/** the same where a heading or the place already says "in use by" */
export const inTheWayText = (places: Launcher[], fleet: Fleet): string => {
  const way = inTheWay(places, fleet)
  return 'by' in way ? way.by : way.state
}

/** the small line under a model's name: which build of it, and its version */
export const buildLine = (l: Launcher | null | undefined): string => [l?.build, l?.version].filter(Boolean).join(' · ')

/** one setup and the places it is set up for: a launcher each, the latest started first */
export interface Setup {
  id: string
  title: string
  /** the small line under it, see `buildLine` */
  line: string
  places: Launcher[]
}

const setupKey = (l: Launcher) => [baseName(l.name), l.dir, l.startScript, l.nodeIds.length].join('|')
const started = (l: Launcher) => l.lastStartedAt ?? 0
const latestFirst = (a: Launcher, b: Launcher) => started(b) - started(a) || a.name.localeCompare(b.name)

/** Launchers that run the same script on other nodes are one setup, so it takes one line; the latest started first. */
export function setupsOf(launchers: Launcher[]): Setup[] {
  const by = new Map<string, Launcher[]>()
  for (const l of [...launchers].sort(latestFirst)) by.set(setupKey(l), [...(by.get(setupKey(l)) ?? []), l])
  const setups = [...by.values()].map((places) => ({ id: places[0].id, title: titleOf(places[0]), line: buildLine(places[0]), places }))
  // two setups of the same title differ in their build or version, or else in what their names say
  return setups.map((s) => (setups.some((x) => x !== s && x.title === s.title && x.line === s.line) ? { ...s, title: s.places[0].name } : s))
}

/** a launcher's setup, everywhere it is set up for */
export const setupOf = (l: Launcher, all: Launcher[]): Launcher[] => all.filter((x) => x.id === l.id || (!x.archived && setupKey(x) === setupKey(l))).sort(latestFirst)

export const matches = (l: Launcher, words: string[]): boolean => {
  const text = [l.name, l.title, l.build, l.version, l.notes, l.dir, l.startScript, ...l.nodeIds].join('\n').toLowerCase()
  return words.every((w) => text.includes(w))
}

/** Trouble first, then what is starting or stopping, then models by who uses them: people, jobs, nobody. */
export function ordered(up: Up[], use: Map<string, DeploymentUse>): Up[] {
  const rank = (u: Up) => {
    const s = stateOf(u)
    if (s === 'failed' || s === 'down') return 0
    if (s !== 'serving') return 1
    const by = use.get(u.d.id)
    return by?.callers.length ? 2 : by?.work.length ? 3 : by?.direct ? 2 : 4
  }
  return [...up].sort((a, b) => rank(a) - rank(b) || b.nodeIds.length - a.nodeIds.length || a.d.createdAt - b.d.createdAt || a.d.id.localeCompare(b.d.id))
}

/** how long, without the seconds */
export const span = (ms: number): string => (ms < 3_600_000 ? `${Math.max(1, Math.floor(ms / 60_000))}m` : formatDuration(ms))
