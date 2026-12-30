import type { Row } from './arrange'
import { even, idsIn, write } from './layout'
import { whereIs } from './on-host'
import { MAX_VIEW_NAME, type SavedView } from './protocol'
import { treeOf, type Open } from './split'

const idsOf = (open: Open) => idsIn(treeOf(open))

/** The same conversations at the same places; the sizes may differ. */
export function sameView(a: Open, b: Open): boolean {
  const [x, y] = [treeOf(a), treeOf(b)]
  return x === null || y === null ? x === y : idsIn(x).join() === idsIn(y).join() && write(even(x)) === write(even(y))
}

/** What a view shows now: where a conversation has ended, the one that goes on in its tmux session, such as after /clear. */
export function openNow({ open, tmux = {} }: Pick<SavedView, 'open' | 'tmux'>, rows: Row[]): SavedView['open'] {
  const ids = idsOf(open)
  const now = ids.map((id) => {
    const row = rows.find((r) => r.id === id)
    if (!tmux[id] || (row && row.where !== 'ended')) return id
    const there = rows.filter((r) => r.where !== 'ended' && r.tmux === tmux[id] && whereIs(r.id).host === whereIs(id).host && (!row || r.agent === row.agent))
    return there.length === 1 && !ids.includes(there[0].id) ? there[0].id : id
  })
  const [session, ...others] = now
  return { ...open, session, ...(others.length > 0 ? { beside: others.join('.') } : {}) }
}

/** The tmux sessions they run in; `was` for those nothing is known about now. */
export const tmuxIn = (open: Open, rows: Row[], was: Record<string, string> = {}): Record<string, string> =>
  Object.fromEntries(
    idsOf(open).flatMap((id) => {
      const row = rows.find((r) => r.id === id)
      const name = row ? row.tmux : was[id]
      return name ? [[id, name]] : []
    }),
  )

export type TabState = 'needs' | 'new' | 'working' | 'quiet'

/** What is the matter in there, the most pressing first. */
export function stateOf(rows: Pick<Row, 'state' | 'unread'>[]): TabState {
  if (rows.some((r) => r.state === 'needs')) return 'needs'
  if (rows.some((r) => r.unread && r.state !== 'working')) return 'new'
  return rows.some((r) => r.state === 'working') ? 'working' : 'quiet'
}

/** What one is called until somebody says something better. */
export function nameFor(open: Open, rows: Row[]): string {
  const names = idsOf(open).map((id) => rows.find((r) => r.id === id)?.title ?? 'Session')
  const name = names.length > 2 ? `${names[0]} + ${names.length - 1} more` : names.join(' + ')
  return name.length > MAX_VIEW_NAME ? `${name.slice(0, MAX_VIEW_NAME - 1).trimEnd()}…` : name
}

/** Which tab's key was pressed. In a browser on a Mac, Cmd and a digit is for its own tabs. */
export function tabKey(e: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'code'>, cmd: boolean): number | null {
  if (e.altKey || e.shiftKey || e.ctrlKey === e.metaKey || (e.metaKey && !cmd)) return null
  const digit = /^Digit([1-9])$/.exec(e.code)?.[1]
  return digit ? Number(digit) : null
}
