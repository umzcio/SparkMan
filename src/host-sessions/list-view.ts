import { useSyncExternalStore } from 'react'
import { SORTS, type AgentId, type SortBy } from './arrange'

/** How somebody has the list of sessions: in what order, and which agents are in it. */
export interface ListView {
  sort: SortBy
  /** none: all of them */
  agents: AgentId[]
}

const KEY = 'sparkman.session-list.view'
const AGENTS: AgentId[] = ['claude', 'codex', 'omp', 'antigravity']

function read(): ListView {
  let saved: { sort?: unknown; agents?: unknown } = {}
  try {
    saved = (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as typeof saved
  } catch {
    // storage is blocked, or something else wrote there
  }
  const { agents } = saved
  return { sort: SORTS.find((s) => s === saved.sort) ?? 'project', agents: Array.isArray(agents) ? AGENTS.filter((a) => agents.includes(a)) : [] }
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
