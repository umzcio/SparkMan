import { idsIn, isUsual, MOST, read, usual, write, type Tree } from './layout'

/** The conversations that are open, as the address says it. */
export interface Open {
  session?: string
  /** the others, with a dot between them */
  beside?: string
  /** how they share the screen, where it isn't as usual: see `write` in layout.ts */
  layout?: string
}

const once = (ids: string[]) => [...new Set(ids)]
const idsOf = ({ session, beside }: Open): string[] => [session, ...(beside?.split('.') ?? [])].filter((id) => id !== undefined)
const as = ([session, ...others]: string[]): Open => ({ session, beside: others.length > 0 ? others.join('.') : undefined })

export const openFrom = (s: Record<string, unknown>): Open => {
  const words = (v: unknown) => (typeof v === 'string' ? v.split('.').filter(Boolean) : [])
  const ids = once([...words(s.session), ...words(s.beside)]).slice(0, MOST)
  const layout = typeof s.layout === 'string' && ids.length > 1 && read(s.layout, ids) ? s.layout : undefined
  return { ...as(ids), ...(layout ? { layout } : {}) }
}

export function treeOf(open: Open): Tree | null {
  const ids = idsOf(open)
  return (open.layout ? read(open.layout, ids) : null) ?? usual(ids)
}

export const toOpen = (t: Tree | null): Open => ({ ...as(idsIn(t)), ...(t !== null && !isUsual(t) ? { layout: write(t) } : {}) })

/** The places they are shown at. One keeps its key while another comes or goes, and with it what was being written there. */
export interface Places {
  shown: Place[]
  /** the key of the one that was used last: the list, the prompts and the bell are about that one */
  active: number
  /** and of the one before it, which stays on screen where only two have room */
  last: number
  next: number
  /** gets active as soon as it is shown */
  want?: string
}
export interface Place {
  key: number
  id: string
}
export const NOWHERE: Places = { shown: [], active: 0, last: 0, next: 1 }

/** The same places after the address changed; the very same when it didn't. */
export function follow(now: Places, open: Open): Places {
  const ids = idsIn(treeOf(open))
  if (ids.length === now.shown.length && ids.every((id, i) => id === now.shown[i].id)) return now
  let { active, next, want } = now
  const shown = ids.map((id, i) => {
    const there = now.shown.find((p) => p.id === id)
    if (there) return there
    // another conversation in the same place, unless that one only moved
    const before = now.shown.at(i)
    if (before && !ids.includes(before.id)) return { key: before.key, id }
    // what came to those that were there is what somebody goes on with; of those that open together it is the first
    if (now.shown.length > 0) active = next
    return { key: next++, id }
  })
  const wanted = shown.find((p) => p.id === want)
  if (wanted) [active, want] = [wanted.key, undefined]
  if (!shown.some((p) => p.key === active)) active = (shown.find((p) => p.key === now.last) ?? shown.at(0))?.key ?? 0
  return { shown, active, last: active === now.active ? now.last : now.active, next, want }
}

/** Goes on with a conversation, now or once it is there. */
export function look(now: Places, id: string): Places {
  const there = now.shown.find((p) => p.id === id)
  if (!there) return { ...now, want: id }
  return there.key === now.active ? now : { ...now, active: there.key, last: now.active }
}

/** The active one, the one before it, and the others: where not all have room, the first ones stay. */
export function order({ shown, active, last }: Places): string[] {
  const rank = (p: Place) => (p.key === active ? 0 : p.key === last ? 1 : 2)
  return [...shown].sort((a, b) => rank(a) - rank(b)).map((p) => p.id)
}
