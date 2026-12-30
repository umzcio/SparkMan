import { follow, look, NOWHERE, openFrom, type Open, type Places } from './split'

/** How somebody left a page with conversations. */
export interface View {
  open: Open
  /** the one they were in, and the one before it */
  active?: string
  last?: string
  /** that one had all the room */
  big?: boolean
  /** the tab they were in: the id of a saved view */
  tab?: string
}

const PAGE = 'sparkman.view.'

/** For this tab, and for the next one that opens. */
const places = () => [sessionStorage, localStorage]

/** `view` as JSON. */
export function keepView(page: string, view: string): void {
  try {
    for (const place of places()) place.setItem(PAGE + page, view)
  } catch {
    // storage is blocked: the page starts with the list
  }
}

export function lastView(page: string): View {
  try {
    const saved = places().flatMap((place) => place.getItem(PAGE + page) ?? []).at(0)
    const view = JSON.parse(saved ?? '{}') as Partial<View>
    return { ...view, open: openFrom({ ...view.open }) }
  } catch {
    return { open: {} }
  }
}

export function forgetViews(): void {
  try {
    for (const place of places()) for (const key of Object.keys(place)) if (key.startsWith(PAGE)) place.removeItem(key)
  } catch {
    // storage is blocked: there are none
  }
}

/** The places for this address: as they were left, when it is about the same conversations. */
export function comeBack(page: string, open: Open): { places: Places; big: boolean; tab?: string } {
  const { open: was, active, last, big, tab } = lastView(page)
  const start = follow(NOWHERE, open)
  if (was.session !== open.session || was.beside !== open.beside) return { places: start, big: false }
  const go = (now: Places, id: string | undefined) => (id !== undefined && now.shown.some((p) => p.id === id) ? look(now, id) : now)
  return { places: go(go(start, last), active), big: big === true && start.shown.length > 1, ...(typeof tab === 'string' ? { tab } : {}) }
}
