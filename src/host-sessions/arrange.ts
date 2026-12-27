import type { PastSession, SessionLine, SessionSummary, TerminalSession } from './protocol'

/** The coding agents SparkMan drives. */
export type AgentId = 'claude' | 'codex' | 'omp' | 'antigravity' | 'kimi' | 'grok'

/** One session in the list, wherever it runs. */
export interface Row {
  agent: AgentId
  id: string
  title: string
  cwd: string
  profile?: string
  model?: string
  /** it can be written to in a terminal, runs here, or has ended */
  where: 'terminal' | 'here' | 'ended'
  /** the tmux session it runs in, or is open in as well */
  tmux?: string
  state: 'needs' | 'working' | 'recent'
  /** Claude itself is at work: not only something it started */
  busy: boolean
  /** since when it waits or works; otherwise when it was last at work */
  at: number
  line?: SessionLine
  /** subagents at work */
  agents: number
  unread: boolean
  pinned: boolean
  hidden: boolean
  fork: boolean
}

const marks = (s: TerminalSession | SessionSummary | PastSession) => ({ ...(s.line ? { line: s.line } : {}), unread: s.unread === true, pinned: s.pinned === true, hidden: s.hidden === true })

export function toRows(agent: AgentId, terminals: TerminalSession[], own: SessionSummary[], past: PastSession[]): Row[] {
  const rows = [
    ...terminals.map(
      (s): Row => ({
        ...marks(s),
        agent,
        id: s.id,
        title: s.title,
        cwd: s.cwd,
        profile: s.profile,
        where: 'terminal',
        ...(s.tmux ? { tmux: s.tmux.session } : {}),
        state: s.state === 'waiting' ? 'needs' : s.state !== 'idle' || s.subagents > 0 ? 'working' : 'recent',
        busy: s.state === 'working',
        at: s.since,
        agents: s.subagents,
        fork: false,
      }),
    ),
    ...own.map(
      (s): Row => ({
        ...marks(s),
        agent,
        id: s.id,
        title: s.title,
        cwd: s.cwd,
        ...(s.profile ? { profile: s.profile } : {}),
        ...(s.model ? { model: s.model } : {}),
        where: 'here',
        ...(s.window ? { tmux: s.window.session } : {}),
        state: s.asks ? 'needs' : s.state === 'running' || s.subagents ? 'working' : 'recent',
        busy: s.state === 'running',
        at: s.asks ? (s.line?.at ?? s.updatedAt) : s.state === 'running' ? (s.since ?? s.updatedAt) : s.updatedAt,
        agents: s.subagents ?? 0,
        fork: s.forkedFrom !== undefined,
      }),
    ),
    ...past.map((s): Row => ({ ...marks(s), agent, id: s.id, title: s.title, cwd: s.cwd, profile: s.profile, where: 'ended', state: 'recent', busy: false, at: s.updatedAt, agents: 0, fork: false })),
  ]
  // one that is on its way from one of the lists to another can be in both
  const seen = new Set<string>()
  // some agents write a folder down with a slash at its end: it is the same folder
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => ({ ...r, cwd: r.cwd.replace(/(?<=.)\/+$/, '') }))
}

/** So many of those that nothing happens in, before somebody asks for more. */
export const FEW = 20

export interface Arranged {
  needs: Row[]
  /** those kept on top, whether they work or not */
  pinned: Row[]
  working: Row[]
  recent: Row[]
  /** how many older ones `recent` leaves out */
  older: number
  /** how many were put away */
  hidden: number
}

const says = (r: Row, words: string[]) => {
  const all = [r.title, r.line?.text, r.cwd, r.profile, r.tmux, r.agent].join(' ').toLowerCase()
  return words.every((w) => all.includes(w))
}

/** Those that wait for somebody first, the longest wait on top; then the pinned ones and those at work, by name, so that they stay where they are; the rest by when they were last at work. `open` ones are always there, and those that a terminal still has. */
export function arrange(rows: Row[], { find = '', all = false, hidden = false, open = [] }: { find?: string; all?: boolean; /** show those that were put away */ hidden?: boolean; open?: string[] } = {}): Arranged {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean)
  const hits = words.length > 0 ? rows.filter((r) => says(r, words)) : rows
  const of = (state: Row['state']) => hits.filter((r) => r.state === state)
  const byName = (a: Row, b: Row) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
  const rest = of('recent')
    .filter((r) => !r.pinned)
    .sort((a, b) => b.at - a.at)
  // whoever looks for one finds it, wherever it is
  const shown = (r: Row) => words.length > 0 || hidden || !r.hidden || open.includes(r.id)
  const there = rest.filter(shown)
  const recent = words.length > 0 || all ? there : there.filter((r, i) => i < FEW || r.where === 'terminal' || r.unread || open.includes(r.id))
  return {
    needs: of('needs').sort((a, b) => a.at - b.at),
    pinned: hits.filter((r) => r.pinned && (r.state === 'working' || (r.state === 'recent' && shown(r)))).sort(byName),
    working: of('working')
      .filter((r) => !r.pinned)
      .sort(byName),
    recent,
    older: there.length - recent.length,
    hidden: rows.filter((r) => r.state === 'recent' && r.hidden).length,
  }
}

export const SORTS = ['project', 'host', 'time'] as const
export type SortBy = (typeof SORTS)[number]

export interface Group {
  key: string
  title: string
  rows: Row[]
}

export const folderName = (cwd: string): string => cwd.split('/').filter(Boolean).at(-1) ?? cwd

/** Those that nothing happens in, under headings: the project or host with the latest one first. */
export function grouped(recent: Row[], by: SortBy, host = 'This host'): Group[] {
  if (by === 'time') return [{ key: 'recent', title: 'Recent', rows: recent }]
  const folders = new Map<string, Row[]>()
  for (const r of recent) folders.set(r.cwd, [...(folders.get(r.cwd) ?? []), r])
  const names = [...folders.keys()].map(folderName)
  // two folders by the same name: where they are tells them apart
  const titleOf = (cwd: string) => (names.filter((n) => n === folderName(cwd)).length > 1 ? cwd : folderName(cwd))
  const groups = by === 'host' ? [{ key: 'host', title: host, rows: recent }] : [...folders].map(([cwd, rows]) => ({ key: cwd, title: titleOf(cwd), rows }))
  return groups.filter((g) => g.rows.length > 0)
}

/** "now", "7m", "2h", "3d": how long ago, in as little room as there is. */
export function ago(at: number, now: number): string {
  const m = Math.max(0, Math.floor((now - at) / 60_000))
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`
}
