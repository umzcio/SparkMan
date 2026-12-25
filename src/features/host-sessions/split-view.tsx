import { Columns2, PanelLeft, X } from 'lucide-react'
import { createContext, useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { PointMenu, type Point } from './point-menu'

/** As wide as a window must be for two conversations; below that the other one is there, but not seen. */
export const WIDE = '(min-width: 80rem)'

/** What the lists of sessions know about those that are open. */
interface Shown {
  active: string | null
  open: string[]
  /** puts one next to the active one; null where there is nothing to put it next to, or no room */
  beside: ((id: string) => void) | null
}
const Context = createContext<Shown>({ active: null, open: [], beside: null })
export const ShownSessions = Context.Provider

/** Around a session in a list: brings the button that opens it beside the other. */
export function SessionRow({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const { open, beside } = useContext(Context)
  return (
    <div className="group/row relative" data-session={id}>
      {children}
      {beside && !open.includes(id) && (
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

/** The lists of sessions: a right click on one of them says where it can open. */
export function SessionsMenu({ onSelect, children }: { onSelect: (id: string) => void; children: ReactNode }) {
  const { open: shown, beside } = useContext(Context)
  const [menu, setMenu] = useState<(Point & { id: string }) | null>(null)
  const [open, setOpen] = useState(false)
  const onContextMenu = (e: MouseEvent) => {
    const id = (e.target as Element).closest<HTMLElement>('[data-session]')?.dataset.session
    if (e.shiftKey || !id || !beside || shown.includes(id)) return
    e.preventDefault()
    // on a Mac, the click has just selected a word
    document.getSelection()?.removeAllRanges()
    setMenu((now) => ({ n: (now?.n ?? 0) + 1, x: e.clientX, y: e.clientY, id }))
    setOpen(true)
  }
  return (
    <div onContextMenu={onContextMenu}>
      {children}
      {menu && (
        <PointMenu at={menu} open={open} onOpenChange={setOpen} label="Session">
          <DropdownMenuItem onSelect={() => onSelect(menu.id)}>
            <PanelLeft />
            Open
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => beside?.(menu.id)}>
            <Columns2 />
            Open beside
          </DropdownMenuItem>
        </PointMenu>
      )}
    </div>
  )
}

/** Above each of two conversations: which one it is. */
export function PaneTitle({ title, active, state, onClose }: { title: string; active: boolean; state: ReactNode; onClose: () => void }) {
  return (
    <div className={cn('hidden h-9 shrink-0 items-center gap-2 border-b pr-1 pl-4 transition-colors duration-150 xl:flex', active ? 'bg-secondary/60' : 'text-muted-foreground')} data-testid="pane-title">
      {state}
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
      <Button size="icon" variant="ghost" className="size-7 text-muted-foreground" onClick={onClose} aria-label={`Close ${title}`} title="Close this side">
        <X />
      </Button>
    </div>
  )
}

const KEY = 'sparkman.split'
/** neither side gets narrower than this, in px */
const LEAST = 320
const EVEN = 0.5
const stored = () => {
  const n = Number(localStorage.getItem(KEY))
  return n > 0 && n < 1 ? n : EVEN
}

/** Between two conversations: whoever drags it changes how much of the room the left one has. Its parent has that as --split. */
export function Divider() {
  const line = useRef<HTMLDivElement>(null)
  const [share, setShare] = useState(stored)
  useLayoutEffect(() => line.current?.parentElement?.style.setProperty('--split', String(share)), [share])

  const change = (to: number) => {
    const width = line.current?.parentElement?.clientWidth ?? 0
    const least = width > 0 ? Math.min(EVEN, LEAST / width) : 0
    const next = Math.max(least, Math.min(1 - least, to))
    setShare(next)
    localStorage.setItem(KEY, next.toFixed(4))
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key]
    if (step === undefined) return
    e.preventDefault()
    change(share + step)
  }
  return (
    <div
      ref={line}
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the two conversations"
      aria-valuenow={Math.round(share * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      title="Drag to change the widths, double-click for equal halves"
      className="group/line hidden w-4 shrink-0 cursor-col-resize touch-none justify-center py-3 outline-none xl:flex"
      onKeyDown={onKeyDown}
      onDoubleClick={() => change(EVEN)}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        // nothing gets selected on the way
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const box = e.currentTarget.parentElement!.getBoundingClientRect()
        change((e.clientX - box.left) / box.width)
      }}
    >
      <span className="w-1 rounded-full bg-transparent transition-colors duration-150 group-hover/line:bg-foreground/20 group-focus-visible/line:bg-ring group-active/line:bg-brand" />
    </div>
  )
}
