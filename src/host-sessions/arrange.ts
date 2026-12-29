import { idOn } from './on-host'
import type { OtherHost, PastSession, SessionLine, SessionSummary, SessionUpdate, TerminalSession } from './protocol'

/** The coding agents SparkMan drives. */
export type AgentId = 'claude' | 'codex' | 'omp' | 'antigravity' | 'kimi' | 'grok'

/** One session in the list, wherever it runs. */
export interface Row {
  agent: AgentId
  /** with the machine, when it isn't this one: see on-host.ts */
  id: string
  /** none: this one */
  host?: OtherHost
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
  /** a later version of its agent is there than the one it runs with */
  update?: SessionUpdate
  fork: boolean
}

const marks = (s: TerminalSession | SessionSummary | PastSession) => ({ ...(s.line ? { line: s.line } : {}), unread: s.unread === true, pinned: s.pinned === true, hidden: s.hidden === true, ...(s.update ? { update: s.update } : {}) })

export function toRows(agent: AgentId, terminals: TerminalSession[], own: SessionSummary[], past: PastSession[], host?: OtherHost): Row[] {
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
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => ({
    ...r,
    cwd: r.cwd.replace(/(?<=.)\/+$/, ''),
    ...(host ? { host, id: idOn(host.id, r.id) } : {}),
    // nobody knows what goes on there: it isn't something to wait for
    ...(host?.online === false ? { state: 'recent' as const, busy: false, agents: 0 } : {}),
  }))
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
  const all = [r.title, r.line?.text, r.cwd, r.profile, r.tmux, r.agent, r.host?.name].join(' ').toLowerCase()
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
  /** of all sessions on another machine */
  host?: OtherHost
}

export const folderName = (cwd: string): string => cwd.split('/').filter(Boolean).at(-1) ?? cwd

/** The machine a session is on; empty for this one. */
export const hostOf = (r: Row): string => r.host?.id ?? ''

/** Those that nothing happens in, under headings: the project or host with the latest one first. A project can be on several machines. */
export function grouped(recent: Row[], by: SortBy, host = 'This host', others: OtherHost[] = []): Group[] {
  if (by === 'time') return [{ key: 'recent', title: 'Recent', rows: recent }].filter((g) => g.rows.length > 0)
  if (by === 'host') {
    const at = (id: string) => recent.filter((r) => hostOf(r) === id)
    const groups: Group[] = [{ key: 'host', title: host, rows: at('') }, ...others.map((o) => ({ key: `host:${o.id}`, title: o.name, rows: at(o.id), host: o }))]
    // where nothing was done yet comes last, and so does what can't be reached
    const latest = (g: Group) => (g.host?.online === false ? -1 : (g.rows[0]?.at ?? 0))
    return groups.filter((g) => g.rows.length > 0 || g.host).sort((a, b) => latest(b) - latest(a))
  }
  const places = new Map<string, { host: string; cwd: string }>()
  for (const r of recent) places.set(`${hostOf(r)}:${r.cwd}`, { host: hostOf(r), cwd: r.cwd })
  // two folders by the same name on one machine: where they are tells them apart
  const twice = new Set([...places.values()].filter((p) => [...places.values()].some((o) => o.host === p.host && o.cwd !== p.cwd && folderName(o.cwd) === folderName(p.cwd))).map((p) => folderName(p.cwd)))
  const titleOf = (cwd: string) => (twice.has(folderName(cwd)) ? cwd : folderName(cwd))
  const groups = new Map<string, Row[]>()
  for (const r of recent) groups.set(titleOf(r.cwd), [...(groups.get(titleOf(r.cwd)) ?? []), r])
  return [...groups].map(([title, rows]) => {
    // the folder on this machine, if there is one: it says which groups are folded up
    const [first] = rows.toSorted((a, b) => hostOf(a).localeCompare(hostOf(b)) || a.cwd.localeCompare(b.cwd))
    return { key: first.cwd, title, rows }
  })
}

/** "now", "7m", "2h", "3d": how long ago, in as little room as there is. */
export function ago(at: number, now: number): string {
  const m = Math.max(0, Math.floor((now - at) / 60_000))
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`
}
