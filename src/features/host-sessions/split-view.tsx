import { Columns2, Maximize2, Minimize2, PanelLeft, X } from 'lucide-react'
import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { PointMenu, type Point } from './point-menu'

/** As wide as a window must be for two conversations; below that the others are there, but not seen. */
export const WIDE = '(min-width: 80rem)'
/** and as high for two rows of them */
export const TALL = '(min-height: 46rem)'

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

const LINE = '1rem'
const parted = (share: string) => `calc((100% - ${LINE}) * var(${share}, 0.5)) ${LINE} minmax(0, 1fr)`
const WHOLE = 'minmax(0, 1fr)'
/** Row and column for each of so many: side by side, two in the right column, two in each. */
const AREAS = [[], ['1 / 1'], ['1 / 1', '1 / 3'], ['1 / 1 / 4', '1 / 3', '3 / 3'], ['1 / 1', '1 / 3', '3 / 3', '3 / 1']]

export const gridFor = (many: number): CSSProperties => ({ gridTemplateColumns: many > 1 ? parted('--split') : WHOLE, gridTemplateRows: many > 2 ? parted('--split-rows') : WHOLE })
export const areaFor = (many: number, at: number): CSSProperties => ({ gridArea: AREAS[many]?.[at] })

/** What the lists of sessions know about those that are open. */
interface Shown {
  active: string | null
  open: string[]
  /** puts one next to those that are open; null where there is none, or no room */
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

/** Above each of several conversations: which one it is. */
export function PaneTitle({ title, active, state, big, onBig, onClose }: { title: string; active: boolean; state: ReactNode; /** it has all the room for itself */ big: boolean; onBig: () => void; onClose: () => void }) {
  const size = big ? 'Show the others again' : 'Enlarge'
  return (
    <div className={cn('flex h-9 shrink-0 items-center gap-2 border-b pr-1 pl-4 transition-colors duration-150', active ? 'bg-secondary/60' : 'text-muted-foreground')} data-testid="pane-title">
      {state}
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
      <span className="flex shrink-0">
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

/** What a line between conversations changes: the widths, or the heights. */
const LINES = {
  widths: { share: '--split', key: 'sparkman.split', least: 320, less: 'ArrowLeft', more: 'ArrowRight' },
  heights: { share: '--split-rows', key: 'sparkman.split-rows', least: 200, less: 'ArrowUp', more: 'ArrowDown' },
} as const
const EVEN = 0.5
const stored = (key: string) => {
  const n = Number(localStorage.getItem(key))
  return n > 0 && n < 1 ? n : EVEN
}

/** Between conversations: whoever drags it changes how much of the room the left ones have, or the upper ones. The grid around it has that as a variable. */
export function Divider({ of, area }: { of: keyof typeof LINES; area: string }) {
  const { share: name, key, least: px, less, more } = LINES[of]
  const wide = of === 'widths'
  const line = useRef<HTMLDivElement>(null)
  const [share, setShare] = useState(() => stored(key))
  useLayoutEffect(() => line.current?.parentElement?.style.setProperty(name, String(share)), [name, share])

  /** without the line itself */
  const room = () => {
    const [box, own] = [line.current!.parentElement!.getBoundingClientRect(), line.current!.getBoundingClientRect()]
    return wide ? { from: box.left + own.width / 2, size: box.width - own.width } : { from: box.top + own.height / 2, size: box.height - own.height }
  }
  const change = (to: number) => {
    const least = Math.min(EVEN, px / Math.max(1, room().size))
    const next = Math.max(least, Math.min(1 - least, to))
    setShare(next)
    localStorage.setItem(key, next.toFixed(4))
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== less && e.key !== more) return
    e.preventDefault()
    change(share + (e.key === less ? -0.02 : 0.02))
  }
  return (
    <div
      ref={line}
      role="separator"
      aria-orientation={wide ? 'vertical' : 'horizontal'}
      aria-label={wide ? 'Width of the conversations' : 'Height of the conversations'}
      aria-valuenow={Math.round(share * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      title={`Drag to change the ${of}, double-click for equal halves`}
      style={{ gridArea: area }}
      className={cn('group/line flex touch-none justify-center outline-none', wide ? 'cursor-col-resize py-3' : 'cursor-row-resize flex-col px-3')}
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
        const { from, size } = room()
        change(((wide ? e.clientX : e.clientY) - from) / size)
      }}
    >
      <span className={cn('rounded-full bg-transparent transition-colors duration-150 group-hover/line:bg-foreground/20 group-focus-visible/line:bg-ring group-active/line:bg-brand', wide ? 'w-1' : 'h-1')} />
    </div>
  )
}
