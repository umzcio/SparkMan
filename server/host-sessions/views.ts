import { MAX_VIEW_NAME, MAX_VIEWS, type SavedView, type ViewBody } from '../../src/host-sessions/protocol.ts'
import { SavedList } from './saved-list.ts'

const isText = (v: unknown, most: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= most
const orNone = (v: unknown, most: number) => v === undefined || isText(v, most)

const isOpen = (v: unknown): v is SavedView['open'] => {
  const o = v as Partial<Record<keyof SavedView['open'], unknown>> | null
  return typeof o === 'object' && o !== null && isText(o.session, 200) && orNone(o.beside, 1200) && orNone(o.layout, 400)
}
const isTmux = (v: unknown): v is Record<string, string> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length <= 6 && Object.entries(v).every(([id, name]) => isText(id, 200) && isText(name, 200))

const isView = (v: unknown): v is SavedView => {
  const s = v as Partial<SavedView> | null
  return typeof s === 'object' && s !== null && typeof s.id === 'string' && typeof s.name === 'string' && isOpen(s.open) && (s.tmux === undefined || isTmux(s.tmux))
}

/** What is wrong with a view somebody wants to save; null when nothing is. */
export function viewError(body: unknown): string | null {
  const b = body as Partial<Record<keyof ViewBody, unknown>> | null
  if (typeof b !== 'object' || b === null) return 'A view needs a name and what is open in it'
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > MAX_VIEW_NAME) return `A name has 1 to ${MAX_VIEW_NAME} characters`
  if (!isOpen(b.open)) return 'open must say which sessions are open'
  if (b.tmux !== undefined && !isTmux(b.tmux)) return 'tmux must say which tmux session each one runs in'
  if (b.at !== undefined && !(Number.isInteger(b.at) && (b.at as number) >= 0)) return 'at must be a place in the list'
  return null
}

/** The saved views of SparkCode: the tabs at the top of the page, on every device. */
export class ViewStore extends SavedList<SavedView> {
  constructor(file: string) {
    super(file, isView, 'views', MAX_VIEWS)
  }

  save({ name, open: { session, beside, layout }, tmux, at }: ViewBody, id?: string): SavedView[] | null {
    const open = { session, ...(beside ? { beside } : {}), ...(layout ? { layout } : {}) }
    return this.put({ name: name.trim(), open, ...(tmux && Object.keys(tmux).length > 0 ? { tmux } : {}) }, id, at)
  }
}
