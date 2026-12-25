/** The conversations that are open, as the address says it. */
export interface Open {
  session?: string
  /** the others, with a dot between them: on the right, below that one, below the first */
  beside?: string
}

/** as many as go on one screen */
export const MOST = 4

const as = ([session, ...others]: string[]): Open => ({ session, beside: others.length > 0 ? others.join('.') : undefined })
const once = (ids: string[]) => [...new Set(ids)]

export const openFrom = (s: Record<string, unknown>): Open => {
  const ids = (v: unknown) => (typeof v === 'string' ? v.split('.').filter(Boolean) : [])
  return as(once([...ids(s.session), ...ids(s.beside)]).slice(0, MOST))
}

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

const idsOf = (shown: Place[]) => shown.map((p) => p.id)

/** The same places after the address changed; the very same when it didn't. */
export function follow(now: Places, { session, beside }: Open): Places {
  const ids = [session, ...(beside?.split('.') ?? [])].filter((id) => id !== undefined)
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

/** Those that are on screen where this many have room. */
export function seen({ shown, active, last }: Places, room: number): Place[] {
  if (shown.length <= room) return shown
  const others = shown.filter((p) => p.key !== active).sort((a, b) => Number(b.key === last) - Number(a.key === last))
  const stay = others.slice(0, room - 1)
  return shown.filter((p) => p.key === active || stay.includes(p))
}

/** `to` instead of `from`. */
export const replace = ({ shown }: Places, from: string, to: string): Open => as(once(idsOf(shown).map((id) => (id === from ? to : id))))

/** One more; where there is no room for it, in the place of the other one. */
export function besides(places: Places, id: string, room: number): Open {
  const other = seen(places, 2).find((p) => p.key !== places.active)
  return places.shown.length < room || !other ? as([...idsOf(places.shown), id]) : replace(places, other.id, id)
}

/** One less: the last one takes its place, so that the others stay where they are. */
export function without({ shown }: Places, id: string): Open {
  const ids = idsOf(shown)
  const last = ids.pop()
  return as(last === undefined || last === id ? ids : ids.map((other) => (other === id ? last : other)))
}
