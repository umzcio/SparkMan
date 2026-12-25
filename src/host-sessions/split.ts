/** The conversations that are open, as the address says it; `beside` is on the right. */
export interface Open {
  session?: string
  beside?: string
}

export const openFrom = (s: Record<string, unknown>): Open => {
  const id = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const [session, beside] = [id(s.session), id(s.beside)]
  if (!session) return { session: beside, beside: undefined }
  return { session, beside: beside === session ? undefined : beside }
}

/** The places they are shown at. One keeps its key while another comes or goes, and with it what was being written there. */
export interface Places {
  shown: Array<{ key: number; id: string }>
  /** the key of the one that was used last: the list, the prompts and the bell are about that one */
  active: number
  next: number
  /** gets active as soon as it is shown */
  want?: string
}
export const NOWHERE: Places = { shown: [], active: 0, next: 1 }

/** The same places after the address changed; the very same when it didn't. */
export function follow(now: Places, { session, beside }: Open): Places {
  const ids = [session, beside].filter((id) => id !== undefined)
  if (ids.length === now.shown.length && ids.every((id, i) => id === now.shown[i].id)) return now
  let { active, next, want } = now
  const shown = ids.map((id, i) => {
    const there = now.shown.find((p) => p.id === id)
    if (there) return there
    // another conversation in the same place, unless that one only moved
    const before = now.shown.at(i)
    if (before && !ids.includes(before.id)) return { key: before.key, id }
    // what came to those that were there is what somebody goes on with; of two that open together it is the first
    if (now.shown.length > 0) active = next
    return { key: next++, id }
  })
  const wanted = shown.find((p) => p.id === want)
  if (wanted) [active, want] = [wanted.key, undefined]
  if (!shown.some((p) => p.key === active)) active = shown[0]?.key ?? 0
  return { shown, active, next, want }
}

/** Goes on with a conversation, now or once it is there. */
export function look(now: Places, id: string): Places {
  const there = now.shown.find((p) => p.id === id)
  if (!there) return { ...now, want: id }
  return there.key === now.active ? now : { ...now, active: there.key }
}

const as = (ids: Array<string | undefined>): Open => ({ session: ids[0], beside: ids[1] })

/** `to` instead of `from`. */
export const replace = ({ shown }: Places, from: string, to: string): Open => as(shown.map((p) => (p.id === from ? to : p.id)).filter((id, i, all) => all.indexOf(id) === i))

/** One more, next to the active one; a third takes the place of the other. */
export function besides({ shown, active }: Places, id: string): Open {
  const at = shown.findIndex((p) => p.key === active)
  if (at < 0) return as([id])
  return at === 1 ? as([id, shown[1].id]) : as([shown[0].id, id])
}

export const without = ({ shown }: Places, id: string): Open => as(shown.filter((p) => p.id !== id).map((p) => p.id))
