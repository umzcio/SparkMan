import { Bot, Columns2, Eye, EyeOff, GitBranch, PanelLeft, Pencil, Pin, PinOff, Search, SquareTerminal } from 'lucide-react'
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { ago, arrange, type Row } from '@/host-sessions/arrange'
import { MAX_TITLE } from '@/host-sessions/protocol'
import { cn } from '@/lib/utils'
import { PointMenu, type Point } from './point-menu'
import { useProfiles } from './profile-picker'
import { useProvider } from './providers'
import { SessionRow, useRowLook, useShown } from './split-view'
import { useMarks } from './use-marks'

const TEST_ID = { terminal: 'terminal-item', here: 'session-item', ended: 'past-item' }
/** so long a finger rests on one for its menu */
const PRESS_MS = 450

/** Amber: it waits for somebody. */
export const NeedsDot = ({ className }: { className?: string }) => <span className={cn('size-1.5 shrink-0 rounded-full bg-level-warn motion-safe:animate-pulse', className)} />

function Glyph({ row }: { row: Row }) {
  const { Mark } = useProvider()
  if (row.state === 'working') return <Mark className="spin-slow size-3" label="working" />
  if (row.state === 'needs') return <NeedsDot />
  if (row.unread) return <span className="size-1.5 rounded-full bg-brand" role="img" aria-label="new" />
  return row.pinned ? <Pin className="size-3 text-muted-foreground" aria-label="pinned" /> : null
}

function Meta({ row, now }: { row: Row; now: number }) {
  const { agents, where, tmux, fork, state, at } = row
  const time = ago(at, now)
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
      {agents > 0 && (
        <span className="flex items-center gap-0.5" title={`${agents} subagent${agents === 1 ? '' : 's'} at work`}>
          <Bot className="size-3" />
          {agents}
        </span>
      )}
      {fork && <GitBranch className="size-3" aria-label="fork" />}
      {(where === 'terminal' || tmux) && (
        <span title={where === 'here' ? `Also open in tmux ${tmux}` : tmux ? `Runs in tmux ${tmux}` : 'Runs in a terminal'}>
          <SquareTerminal className="size-3" aria-label="in a terminal" />
        </span>
      )}
      <span title={state === 'needs' ? 'Since when it waits for you' : state === 'working' ? 'Since when it works' : 'Last used'}>{time}</span>
    </span>
  )
}

/** In the place of its name: Enter or a click elsewhere keeps what was typed, Escape doesn't. */
function NameField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const over = useRef(false)
  const done = (to: string | null) => {
    if (over.current) return
    over.current = true
    const name = to?.trim()
    onDone(name && name !== title ? name : null)
  }
  return (
    <input
      autoFocus
      defaultValue={title}
      maxLength={MAX_TITLE}
      aria-label="New name"
      className="-my-0.5 -ml-1 h-6 w-full min-w-0 rounded-md bg-background px-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:text-base"
      onFocus={(e) => e.target.select()}
      onBlur={(e) => done(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) done(e.currentTarget.value)
        if (e.key === 'Escape') {
          e.stopPropagation()
          done(null)
        }
      }}
    />
  )
}

function Item({ row, title, login, now, naming, onSelect, onName }: { row: Row; title: string; /** when it isn't the usual one */ login: string | null; now: number; naming: boolean; onSelect: (id: string) => void; onName: (title: string | null) => void }) {
  const look = useRowLook()
  const { active } = useShown()
  const needs = row.state === 'needs'
  const box = cn(
    'grid w-full grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center gap-x-1.5 rounded-lg px-2 py-2 text-left transition-colors duration-150 hover:bg-muted/50',
    look(row.id),
    needs && (row.id === active ? 'bg-level-warn/15 hover:bg-level-warn/15' : 'bg-level-warn/[0.07] hover:bg-level-warn/15'),
    row.hidden && row.state === 'recent' && 'opacity-55',
  )
  const parts = (name: ReactNode) => (
    <>
      <span className="grid h-5 place-items-center">
        <Glyph row={row} />
      </span>
      {name}
      <Meta row={row} now={now} />
      {/* as high without a text: that of a terminal comes a moment later */}
      <span className="col-span-2 col-start-2 mt-0.5 flex h-4.5 min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <span className={cn('min-w-0 flex-1 truncate', needs && 'text-level-warn')}>{row.line?.text ?? (row.where === 'here' && 'Nothing said yet')}</span>
        {login && <span className="max-w-28 shrink-0 truncate rounded-[5px] border px-1.5 text-[11px] leading-4">{login}</span>}
      </span>
    </>
  )
  if (naming) return <div className={box}>{parts(<NameField title={title} onDone={onName} />)}</div>
  return (
    <button
      type="button"
      onClick={() => onSelect(row.id)}
      aria-current={row.id === active}
      data-testid={TEST_ID[row.where]}
      title={row.cwd}
      className={cn(box, 'active:scale-[0.99] pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]')}
    >
      {parts(<span className={cn('truncate text-sm', row.unread && row.state === 'recent' && 'font-semibold')}>{title}</span>)}
    </button>
  )
}

/** All sessions, wherever they run: those that wait for somebody, those at work, and the rest. */
export function SessionList({ rows, onSelect }: { rows: Row[]; onSelect: (id: string) => void }) {
  const { open: shown, beside } = useShown()
  const profiles = useProfiles()
  const { mark, rename, naming } = useMarks()
  const reduce = useReducedMotion()
  const [find, setFind] = useState('')
  const [all, setAll] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const { needs, working, recent, older, hidden: away } = arrange(rows, { find, all, hidden, open: [...shown, ...(renaming ? [renaming] : [])] })
  const now = Date.now()
  const finding = find.trim() !== ''
  /** whoever types sees the hits at once */
  const moves = !reduce && !finding

  const [menu, setMenu] = useState<(Point & { id: string }) | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const at = rows.find((r) => r.id === menu?.id)
  const openMenu = (target: EventTarget, x: number, y: number) => {
    const id = (target as Element).closest<HTMLElement>('[data-session]')?.dataset.session
    if (!id || id === renaming) return false
    // on a Mac, the click has just selected a word
    document.getSelection()?.removeAllRanges()
    setMenu((before) => ({ n: (before?.n ?? 0) + 1, x, y, id }))
    setMenuOpen(true)
    return true
  }
  /** a finger that rests on one; letting go afterwards doesn't open it */
  const press = useRef<{ timer: number; x: number; y: number; opened: boolean } | null>(null)
  const endPress = () => press.current && window.clearTimeout(press.current.timer)
  const onPointerDown = (e: PointerEvent) => {
    endPress()
    press.current = null
    if (e.pointerType !== 'touch') return
    const { target, clientX: x, clientY: y } = e
    const p = { x, y, opened: false, timer: window.setTimeout(() => (p.opened = openMenu(target, x, y)), PRESS_MS) }
    press.current = p
  }
  const onContextMenu = (e: MouseEvent) => {
    if (e.shiftKey) return
    // Android asks for a menu by itself after a while
    endPress()
    if (press.current?.opened) return e.preventDefault()
    if (!openMenu(e.target, e.clientX, e.clientY)) return
    if (press.current) press.current.opened = true
    e.preventDefault()
  }

  const group = (title: string, list: Row[], look: { warn?: boolean; count?: boolean } = {}) =>
    list.length > 0 && (
      <section aria-label={title}>
        <motion.h2 layout={moves ? 'position' : false} transition={MOVE} className={cn('flex items-baseline justify-between px-2 pt-3 pb-1 text-xs font-medium', look.warn ? 'text-level-warn' : 'text-muted-foreground')}>
          {title}
          {look.count && <span className="font-normal tabular-nums">{list.length}</span>}
        </motion.h2>
        <ul className="flex flex-col gap-0.5">
          {list.map((r) => (
            <motion.li key={r.id} {...(moves ? { layout: 'position' as const, layoutId: r.id } : { layout: false })} transition={MOVE}>
              <SessionRow id={r.id} title={r.title} quiet={renaming === r.id}>
                <Item
                  row={r}
                  title={naming?.id === r.id ? naming.title : r.title}
                  login={profiles.length > 1 && r.profile && r.profile !== profiles[0].name ? r.profile : null}
                  now={now}
                  naming={renaming === r.id}
                  onSelect={onSelect}
                  onName={(title) => {
                    setRenaming(null)
                    if (title) rename({ id: r.id, title })
                  }}
                />
              </SessionRow>
            </motion.li>
          ))}
        </ul>
      </section>
    )
  const first = [...needs, ...working, ...recent][0]
  return (
    <>
      <div className="relative mx-2 mt-2 mb-1 shrink-0">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          value={find}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setFind('')
            if (e.key === 'Enter' && finding && first) onSelect(first.id)
          }}
          placeholder="Find a session…"
          aria-label="Find a session"
          autoComplete="off"
          className="h-8 w-full rounded-lg bg-foreground/[0.045] pr-2 pl-8 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:h-10 max-md:text-base"
        />
      </div>
      <motion.div
        layoutScroll
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
        data-testid="sessions"
        onContextMenu={onContextMenu}
        onPointerDown={onPointerDown}
        onPointerMove={(e) => press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 10 && endPress()}
        onPointerUp={endPress}
        onPointerCancel={endPress}
        // the finger lifts: the row would take the focus, and the menu close
        onMouseDownCapture={(e) => press.current?.opened && e.preventDefault()}
        onClickCapture={(e) => {
          if (!press.current?.opened) return
          press.current = null
          e.stopPropagation()
          e.preventDefault()
        }}
      >
        <LayoutGroup>
          {group('Needs you', needs, { warn: true, count: true })}
          {group('Working', working, { count: true })}
          {group('Recent', recent)}
        </LayoutGroup>
        {!first && <p className="enter-fade px-2 py-6 text-center text-sm text-muted-foreground">{finding ? 'No session says that.' : 'No sessions yet.'}</p>}
        {!finding && (older > 0 || all || away > 0) && (
          <div className="flex justify-center gap-4 pt-2.5 text-xs text-muted-foreground [&_button]:rounded-sm [&_button]:py-1 [&_button]:transition-colors [&_button:hover]:text-foreground">
            {(older > 0 || all) && (
              <button type="button" onClick={() => setAll(!all)}>
                {all ? 'Show fewer' : `Show ${older} older`}
              </button>
            )}
            {away > 0 && (
              <button type="button" onClick={() => setHidden(!hidden)}>
                {hidden ? 'Hide them again' : `${away} hidden`}
              </button>
            )}
          </div>
        )}
        {menu && at && (
          <PointMenu at={menu} open={menuOpen} onOpenChange={setMenuOpen} label="Session">
            {!shown.includes(at.id) && (
              <>
                <DropdownMenuItem onSelect={() => onSelect(at.id)}>
                  <PanelLeft />
                  Open
                </DropdownMenuItem>
                {beside && (
                  <DropdownMenuItem onSelect={() => beside(at.id)}>
                    <Columns2 />
                    Open beside
                  </DropdownMenuItem>
                )}
              </>
            )}
            {/* nothing can be typed into a terminal outside tmux */}
            {(at.where !== 'terminal' || at.tmux) && (
              <>
                {!shown.includes(at.id) && <DropdownMenuSeparator />}
                <DropdownMenuItem onSelect={() => setRenaming(at.id)}>
                  <Pencil />
                  Rename
                </DropdownMenuItem>
              </>
            )}
            {at.state === 'recent' && (
              <>
                <DropdownMenuItem onSelect={() => mark({ id: at.id, marks: { pinned: !at.pinned } })}>
                  {at.pinned ? <PinOff /> : <Pin />}
                  {at.pinned ? 'Unpin' : 'Pin'}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => mark({ id: at.id, marks: { hidden: !at.hidden } })}>
                  {at.hidden ? <Eye /> : <EyeOff />}
                  {at.hidden ? 'Show again' : 'Hide'}
                </DropdownMenuItem>
              </>
            )}
          </PointMenu>
        )}
      </motion.div>
    </>
  )
}

const MOVE = { type: 'spring', duration: 0.35, bounce: 0 } as const

/** At the top of the page: who waits for somebody, and how many are at work. */
export function Activity({ rows, active, onSelect }: { rows: Row[]; active: string | null; onSelect: (id: string) => void }) {
  const { needs, working } = arrange(rows)
  const [first] = needs
  const go = needs.find((r) => r.id !== active) ?? first
  return (
    <div className="@container">
      <div className="flex h-8 min-w-0 items-center gap-2.5 overflow-hidden whitespace-nowrap" data-testid="activity">
        {first && (
          <button
            type="button"
            className="enter-fade hidden h-7 min-w-0 items-center gap-2 rounded-full bg-level-warn/15 px-3 font-medium text-level-warn transition-[background-color,scale] duration-150 hover:bg-level-warn/25 active:scale-[0.97] @[5rem]:flex"
            onClick={() => onSelect(go.id)}
            title="Go there"
          >
            <NeedsDot />
            <span className="truncate">{needs.length > 1 ? `${needs.length} need you` : `${first.title} needs you`}</span>
          </button>
        )}
        {working.length > 0 ? (
          <span className={cn('hidden shrink-0 items-center gap-2 tabular-nums', first ? '@2xs:flex' : '@[5.5rem]:flex')}>
            {!first && <span className="size-1.5 rounded-full bg-level-info motion-safe:animate-pulse" aria-hidden />}
            {working.length} working
          </span>
        ) : (
          !first && (
            <span className="hidden items-center gap-2 @[8.5rem]:flex">
              <span className="size-1.5 rounded-full bg-muted-foreground/60" aria-hidden />
              Nothing running
            </span>
          )
        )}
      </div>
    </div>
  )
}
