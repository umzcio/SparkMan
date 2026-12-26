import { Columns2, Equal, LayoutGrid, Plus, Rows2, Undo2 } from 'lucide-react'
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { Row } from '@/host-sessions/arrange'
import { boxes, css, evened, LAYOUTS, moved, MOST, sideAt, splits, type Box, type Line, type Side, type Size, type Tree } from '@/host-sessions/layout'
import { cn } from '@/lib/utils'

export const placed = ({ x, y, w, h }: Box): CSSProperties => ({ left: css(x), top: css(y), width: css(w), height: css(h) })

/** How large something is; null before it is there. */
export function useSize(el: HTMLElement | null): Size | null {
  const [size, setSize] = useState<Size | null>(null)
  useLayoutEffect(() => {
    if (!el) return
    const read = () => {
      const { width: w, height: h } = el.getBoundingClientRect()
      setSize((was) => (w === 0 || h === 0 ? null : was?.w === w && was.h === h ? was : { w, h }))
    }
    read()
    const watch = new ResizeObserver(read)
    watch.observe(el)
    return () => watch.disconnect()
  }, [el])
  return size
}

// ---- the lines between conversations ----

const keyOf = (l: Line) => `${l.path.join('.')}:${l.after}`

/** Puts everything where `t` has it, without React: many times a second while somebody drags. */
function lay(stage: HTMLElement, t: Tree) {
  const { panes, lines } = boxes(t)
  for (const el of stage.querySelectorAll<HTMLElement>('[data-pane]')) {
    const box = panes.get(el.dataset.pane!)
    if (box) Object.assign(el.style, placed(box))
  }
  for (const el of stage.querySelectorAll<HTMLElement>('[data-line]')) {
    const line = lines.find((l) => keyOf(l) === el.dataset.line)
    if (line) Object.assign(el.style, placed(line.box))
  }
}

/** Between conversations: whoever drags it changes how much of the room each side has. */
export function Lines({ tree, stage, onChange }: { tree: Tree; stage: HTMLElement; /** another one with the same conversations */ onChange: (tree: Tree) => void }) {
  return boxes(tree).lines.map((l) => <LineBetween key={keyOf(l)} line={l} tree={tree} stage={stage} onChange={onChange} />)
}

const STEP = 24

function LineBetween({ line, tree, stage, onChange }: { line: Line; tree: Tree; stage: HTMLElement; onChange: (tree: Tree) => void }) {
  const wide = line.dir === 'row'
  const drag = useRef<{ from: number; now: Tree } | null>(null)
  const size = () => {
    const { width: w, height: h } = stage.getBoundingClientRect()
    return { w, h }
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const by = { [wide ? 'ArrowLeft' : 'ArrowUp']: -STEP, [wide ? 'ArrowRight' : 'ArrowDown']: STEP }[e.key]
    if (!by) return
    e.preventDefault()
    onChange(moved(tree, line, by, size()))
  }
  const end = () => {
    const now = drag.current?.now
    drag.current = null
    if (now && now !== tree) onChange(now)
  }
  const at = line.box[wide ? 'x' : 'y']
  return (
    <div
      role="separator"
      aria-orientation={wide ? 'vertical' : 'horizontal'}
      aria-label={wide ? 'Width of the conversations' : 'Height of the conversations'}
      aria-valuenow={Math.round(at[0] * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      title={`Drag to change the ${wide ? 'widths' : 'heights'}, double-click for equal parts`}
      data-line={keyOf(line)}
      style={placed(line.box)}
      className={cn('group/line absolute flex touch-none justify-center outline-none', wide ? 'cursor-col-resize py-3' : 'cursor-row-resize flex-col px-3')}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange(evened(tree, line.path))}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        // nothing gets selected on the way
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { from: wide ? e.clientX : e.clientY, now: tree }
      }}
      onPointerMove={(e) => {
        const { current: d } = drag
        if (!d) return
        const by = (wide ? e.clientX : e.clientY) - d.from
        if (by === 0 && d.now === tree) return
        d.now = moved(tree, line, by, size())
        lay(stage, d.now)
      }}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <span className={cn('rounded-full bg-transparent transition-colors duration-150 group-hover/line:bg-foreground/20 group-focus-visible/line:bg-ring group-active/line:bg-brand', wide ? 'w-1' : 'h-1')} />
    </div>
  )
}

// ---- dragging a conversation ----

export type StartDrag = (e: PointerEvent, id: string, title: string) => void
/** `at`: next to which one; none when nothing is open */
export interface Drop {
  at: string | null
  side: Side
}
interface Hint {
  box: CSSProperties
  text: string
  drop: Drop | null
}
/** so far the pointer goes before it is a drag, and not a click */
const FAR = 6
const SAYS: Record<Side, string> = { left: 'Split left', right: 'Split right', top: 'Split up', bottom: 'Split down', center: 'Open here instead' }

/** Shows where a conversation goes that somebody drags over the others, from the list or by its title. */
export function DragLayer({ ref, stage, open, onDrop }: { ref: Ref<StartDrag>; stage: HTMLElement | null; open: string[]; onDrop: (id: string, drop: Drop) => void }) {
  const [drag, setDrag] = useState<{ title: string; x: number; y: number; hint: Hint | null } | null>(null)
  const latest = useRef({ stage, open, onDrop })
  latest.current = { stage, open, onDrop }

  const hintAt = (id: string, x: number, y: number): Hint | null => {
    const { stage, open } = latest.current
    const all = stage?.getBoundingClientRect()
    if (!stage || !all || x < all.left || x > all.right || y < all.top || y > all.bottom) return null
    if (open.length === 0) return { box: { inset: 0 }, text: 'Open here', drop: { at: null, side: 'center' } }
    const over = [...stage.querySelectorAll<HTMLElement>('[data-pane]')].map((el) => ({ at: el.dataset.pane!, r: el.getBoundingClientRect() })).find(({ r }) => r.width > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
    if (!over || over.at === id) return null
    const { at, r } = over
    const side = sideAt((x - r.left) / r.width, (y - r.top) / r.height)
    const [w, h] = [side === 'left' || side === 'right' ? r.width / 2 : r.width, side === 'top' || side === 'bottom' ? r.height / 2 : r.height]
    const there = open.includes(id)
    const no = side === 'center' ? null : open.length >= MOST && !there ? `${MOST} is the most` : splits({ w: r.width, h: r.height }, side) ? null : 'Too small to split'
    return {
      box: { left: r.left - all.left + (side === 'right' ? w : 0), top: r.top - all.top + (side === 'bottom' ? h : 0), width: w, height: h },
      text: no ?? (side === 'center' && there ? 'Swap' : SAYS[side]),
      drop: no ? null : { at, side },
    }
  }

  useImperativeHandle(ref, () => (e, id, title) => {
    // on a Mac, Ctrl and a click is a right click
    if (e.button !== 0 || e.ctrlKey) return
    const [x0, y0] = [e.clientX, e.clientY]
    const over = new AbortController()
    let hint: Hint | null = null
    let going = false
    const end = () => {
      over.abort()
      setDrag(null)
      if (!going) return
      document.documentElement.removeAttribute('data-dragging')
      // letting go isn't a click on what is under the pointer
      const no = (c: Event) => {
        c.stopPropagation()
        c.preventDefault()
      }
      window.addEventListener('click', no, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', no, { capture: true }), 0)
    }
    const on = <K extends keyof WindowEventMap>(name: K, fn: (e: WindowEventMap[K]) => void) => window.addEventListener(name, fn, { capture: true, signal: over.signal })
    on('pointermove', (m) => {
      if (m.pointerId !== e.pointerId) return
      // it was let go where the page didn't see it, as in a menu of the browser
      if (m.buttons === 0) return end()
      if (!going) {
        if (Math.hypot(m.clientX - x0, m.clientY - y0) < FAR) return
        going = true
        document.documentElement.setAttribute('data-dragging', '')
        document.getSelection()?.removeAllRanges()
      }
      hint = hintAt(id, m.clientX, m.clientY)
      setDrag({ title, x: m.clientX, y: m.clientY, hint })
    })
    on('pointerup', (m) => {
      if (m.pointerId !== e.pointerId) return
      const drop = going ? hint?.drop : null
      end()
      if (drop) latest.current.onDrop(id, drop)
    })
    on('pointercancel', end)
    // of the window: the page's own fields lose the focus all the time
    on('blur', (b) => b.target === window && end())
    on('keydown', (k) => {
      if (!going || k.key !== 'Escape') return
      // here it doesn't stop what is running in the conversation
      k.stopPropagation()
      k.preventDefault()
      end()
    })
  }, [])

  if (!drag) return null
  const { hint } = drag
  return (
    <>
      {hint && (
        <div
          className={cn('pointer-events-none absolute z-20 grid place-items-center rounded-xl border-2 transition-[left,top,width,height] duration-100 motion-reduce:transition-none', hint.drop ? 'border-brand bg-brand/15' : 'border-muted-foreground/60 bg-muted-foreground/10')}
          style={hint.box}
          data-testid="drop-hint"
        >
          <span className={cn('rounded-full px-3 py-1 text-xs font-medium', hint.drop ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>{hint.text}</span>
        </div>
      )}
      {createPortal(
        <div className="pointer-events-none fixed top-0 left-0 z-50 max-w-64 truncate rounded-lg border bg-popover px-3 py-1.5 text-sm shadow-lg" style={{ transform: `translate(${drag.x + 14}px, ${drag.y + 10}px)` }} aria-hidden>
          {drag.title}
        </div>,
        document.body,
      )}
    </>
  )
}

// ---- without dragging ----

/** Splits a conversation, with one of the others or a new one. */
export function SplitMenu({ title, side, rows, off, onPick, onNew }: { title: string; side: 'right' | 'bottom'; /** those that aren't open */ rows: Row[]; /** why it can't be split */ off: string | null; onPick: (id: string) => void; onNew: () => void }) {
  const name = side === 'right' ? 'Split right' : 'Split down'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="ghost" className="size-7 text-muted-foreground @max-[20rem]:hidden" disabled={off !== null} aria-label={`${name}: ${title}`} title={off ?? name}>
          {side === 'right' ? <Columns2 /> : <Rows2 />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-64">
        <DropdownMenuItem onSelect={onNew}>
          <Plus />
          New session…
        </DropdownMenuItem>
        {rows.length > 0 && <DropdownMenuSeparator />}
        {rows.slice(0, 50).map((r) => (
          <DropdownMenuItem key={r.id} onSelect={() => onPick(r.id)}>
            <span className={cn('size-1.5 shrink-0 rounded-full', r.state === 'needs' ? 'bg-level-warn' : r.state === 'working' ? 'bg-level-info' : 'bg-muted-foreground/50')} aria-hidden />
            <span className="truncate">{r.title}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const [WIDE, HIGH, BETWEEN] = [30, 20, 2]
function Picture({ tree }: { tree: Tree }) {
  const at = ([share]: Box['x'], all: number) => share * all
  return (
    <svg viewBox={`0 0 ${WIDE} ${HIGH}`} className="w-full" aria-hidden>
      {[...boxes(tree).panes].map(([id, { x, y, w, h }]) => (
        <rect key={id} x={at(x, WIDE) + BETWEEN / 2} y={at(y, HIGH) + BETWEEN / 2} width={at(w, WIDE) - BETWEEN} height={at(h, HIGH) - BETWEEN} rx="1.5" className="fill-current opacity-35" />
      ))}
    </svg>
  )
}

/** Ready-made layouts, equal parts, and the way back. */
export function LayoutMenu({ why, onPick, onEven, onUndo }: { /** why this one can't be had; null when it can */ why: (tree: Tree, many: number) => string | null; onPick: (of: (ids: string[]) => Tree, many: number) => void; onEven: (() => void) | null; onUndo: (() => void) | null }) {
  const [open, setOpen] = useState(false)
  const all = useMemo(() => LAYOUTS.map((l) => ({ ...l, tree: l.of('abcdef'.slice(0, l.many).split('')) })), [])
  const act = (icon: ReactNode, name: string, fn: (() => void) | null) => (
    <Button variant="ghost" size="sm" className="flex-1" onClick={() => fn?.()} disabled={!fn}>
      {icon}
      {name}
    </Button>
  )
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="icon" variant="ghost" className="size-8 text-muted-foreground" aria-label="Layout" title="Layout">
          <LayoutGrid />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 gap-3 p-3" aria-label="Layout">
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Layouts">
          {all.map(({ name, many, of, tree }) => {
            const no = why(tree, many)
            return (
              <button
                key={name}
                type="button"
                className="rounded-md border p-1.5 text-foreground transition-colors duration-150 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-35 disabled:hover:bg-transparent"
                disabled={no !== null}
                aria-label={name}
                title={no ? `${name}: ${no}` : name}
                onClick={() => {
                  setOpen(false)
                  onPick(of, many)
                }}
              >
                <Picture tree={tree} />
              </button>
            )
          })}
        </div>
        <p className="text-xs text-muted-foreground">Or drag a session from the list to an edge of a conversation, and a conversation by its title.</p>
        <div className="-m-1 flex gap-1 border-t pt-2">
          {act(<Equal />, 'Equal parts', onEven)}
          {act(<Undo2 />, 'Undo', onUndo)}
        </div>
      </PopoverContent>
    </Popover>
  )
}
