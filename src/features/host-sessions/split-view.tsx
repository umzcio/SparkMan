import { Columns2, Maximize2, Minimize2, X } from 'lucide-react'
import { createContext, useContext, type PointerEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { StartDrag } from './layout-view'

/** As wide as a window must be for two conversations; below that the others are there, but not seen. */
export const WIDE = '(min-width: 80rem)'

/** Whether the message box is down to one line, for more of the conversation: that of the ones beside the one somebody is in. */
export const SmallBox = createContext(false)

/** What is there instead of a box that nobody can write in; a click brings all of it. */
export function OneLine({ children }: { children: ReactNode }) {
  return (
    <div className="shrink-0 px-2 pb-1.5 md:px-4 md:pb-2" data-box="small">
      <button type="button" className="block h-10 w-full truncate rounded-xl border border-foreground/10 bg-surface-2 px-4 text-left text-sm text-muted-foreground dark:bg-foreground/[0.09]">
        {children}
      </button>
    </div>
  )
}

/** What the list of sessions knows about those that are open. */
interface Shown {
  active: string | null
  open: string[]
  /** puts one next to those that are open; null where there is none, or no room */
  beside: ((id: string) => void) | null
  /** begins to drag one to the others; null where only one has room */
  drag: StartDrag | null
}
const Context = createContext<Shown>({ active: null, open: [], beside: null, drag: null })
export const ShownSessions = Context.Provider
export const useShown = () => useContext(Context)

/** Around a session in a list: brings the button that opens it beside the other. */
export function SessionRow({ id, title, quiet = false, children }: { id: string; title: string; /** without that button */ quiet?: boolean; children: ReactNode }) {
  const { open, beside, drag } = useContext(Context)
  return (
    // a finger scrolls the list, or rests on one for its menu
    <div className="group/row relative" data-session={id} onPointerDown={(e) => !quiet && e.pointerType !== 'touch' && drag?.(e, id, title)}>
      {children}
      {beside && !quiet && !open.includes(id) && (
        <Button
          size="icon"
          variant="outline"
          className="absolute top-1.5 right-1.5 hidden size-7 bg-card text-muted-foreground group-focus-within/row:grid group-hover/row:grid hover:text-foreground dark:bg-card dark:hover:bg-accent pointer-coarse:hidden"
          onClick={() => beside(id)}
          aria-label={`Open ${title} beside`}
          title="Open beside"
        >
          <Columns2 />
        </Button>
      )}
    </div>
  )
}

/** How a session in a list looks when it is open. */
export function useRowLook(): (id: string) => string | false {
  const { active, open } = useContext(Context)
  return (id) => (id === active ? 'bg-secondary' : open.includes(id) && 'bg-secondary/50')
}

/** Above each of several conversations: which one it is. */
export function PaneTitle({ title, active, state, big, splits, onDrag, onBig, onClose }: { title: string; active: boolean; state: ReactNode; /** it has all the room for itself */ big: boolean; /** what splits it */ splits: ReactNode; onDrag: (e: PointerEvent) => void; onBig: () => void; onClose: () => void }) {
  const size = big ? 'Show the others again' : 'Enlarge'
  return (
    <div
      onPointerDown={(e) => !(e.target as Element).closest('button') && onDrag(e)}
      className={cn('flex h-9 shrink-0 items-center gap-2 border-b pr-1 pl-4 transition-colors duration-150 select-none', !big && 'cursor-grab touch-none', active ? 'bg-secondary/60' : 'text-muted-foreground')} data-testid="pane-title">
      {state}
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
      <span className="flex shrink-0">
        {!big && splits}
        <Button size="icon" variant="ghost" className="size-7 text-muted-foreground" onClick={onBig} aria-label={big ? size : `${size} ${title}`} title={size}>
          {big ? <Minimize2 /> : <Maximize2 />}
        </Button>
        <Button size="icon" variant="ghost" className="size-7 text-muted-foreground" onClick={onClose} aria-label={`Close ${title}`} title="Close">
          <X />
        </Button>
      </span>
    </div>
  )
}
