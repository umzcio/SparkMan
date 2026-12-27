import { useSyncExternalStore } from 'react'
import { SORTS, type AgentId, type SortBy } from './arrange'

/** How somebody has the list of sessions: in what order, which agents are in it, and what is folded up. */
export interface ListView {
  sort: SortBy
  /** none: all of them */
  agents: AgentId[]
  /** the groups that are folded up, by key */
  closed: string[]
}

const KEY = 'sparkman.session-list.view'
const AGENTS: AgentId[] = ['claude', 'codex', 'omp', 'antigravity', 'kimi', 'grok']

function read(): ListView {
  let saved: { sort?: unknown; agents?: unknown; closed?: unknown } = {}
  try {
    saved = (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as typeof saved
  } catch {
    // storage is blocked, or something else wrote there
  }
  const { agents, closed } = saved
  return { sort: SORTS.find((s) => s === saved.sort) ?? 'project', agents: Array.isArray(agents) ? AGENTS.filter((a) => agents.includes(a)) : [], closed: Array.isArray(closed) ? closed.filter((k) => typeof k === 'string') : [] }
}

let now: ListView | null = null
const watching = new Set<() => void>()
const listView = () => (now ??= read())
const watch = (changed: () => void) => {
  watching.add(changed)
  return () => watching.delete(changed)
}

export const useListView = (): ListView => useSyncExternalStore(watch, listView)

export function keepListView(view: Partial<ListView>): void {
  now = { ...listView(), ...view }
  try {
    localStorage.setItem(KEY, JSON.stringify(now))
  } catch {
    // it stays for as long as the page is open
  }
  for (const changed of watching) changed()
}
