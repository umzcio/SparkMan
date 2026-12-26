import type { PastSession, SessionLine, SessionSummary, TerminalSession } from './protocol'

/** One session in the list, wherever it runs. */
export interface Row {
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

export function toRows(terminals: TerminalSession[], own: SessionSummary[], past: PastSession[]): Row[] {
  const rows = [
    ...terminals.map(
      (s): Row => ({
        ...marks(s),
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
    ...past.map((s): Row => ({ ...marks(s), id: s.id, title: s.title, cwd: s.cwd, profile: s.profile, where: 'ended', state: 'recent', busy: false, at: s.updatedAt, agents: 0, fork: false })),
  ]
  // one that is on its way from one of the lists to another can be in both
  const seen = new Set<string>()
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id))
}

/** So many of those that nothing happens in, before somebody asks for more. */
export const FEW = 10

export interface Arranged {
  needs: Row[]
  working: Row[]
  recent: Row[]
  /** how many older ones `recent` leaves out */
  older: number
  /** how many were put away */
  hidden: number
}

const says = (r: Row, words: string[]) => {
  const all = [r.title, r.line?.text, r.cwd, r.profile, r.tmux].join(' ').toLowerCase()
  return words.every((w) => all.includes(w))
}

/** Those that wait for somebody first, the longest wait on top; those at work by name, so that they stay where they are; the rest by when they were last at work. `open` ones are always there, and those that a terminal still has. */
export function arrange(rows: Row[], { find = '', all = false, hidden = false, open = [] }: { find?: string; all?: boolean; /** show those that were put away */ hidden?: boolean; open?: string[] } = {}): Arranged {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean)
  const hits = words.length > 0 ? rows.filter((r) => says(r, words)) : rows
  const of = (state: Row['state']) => hits.filter((r) => r.state === state)
  const rest = of('recent').sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at)
  // whoever looks for one finds it, wherever it is
  const there = rest.filter((r) => words.length > 0 || hidden || !r.hidden || open.includes(r.id))
  const recent = words.length > 0 || all ? there : there.filter((r, i) => i < FEW || r.where === 'terminal' || r.pinned || r.unread || open.includes(r.id))
  return {
    needs: of('needs').sort((a, b) => a.at - b.at),
    working: of('working').sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id)),
    recent,
    older: there.length - recent.length,
    hidden: rows.filter((r) => r.state === 'recent' && r.hidden).length,
  }
}

/** "now", "7m", "2h", "3d": how long ago, in as little room as there is. */
export function ago(at: number, now: number): string {
  const m = Math.max(0, Math.floor((now - at) / 60_000))
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`
}
