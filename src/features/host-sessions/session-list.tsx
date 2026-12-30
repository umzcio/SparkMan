import { ArrowDownUp, ArrowUpCircle, Bot, ChevronDown, ChevronsDownUp, ChevronsUpDown, Clock3, Columns2, Eye, EyeOff, Folder, GitBranch, PanelLeft, Pencil, Pin, PinOff, Search, Server, SquareTerminal } from 'lucide-react'
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { HostMark } from '@/components/host-mark'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ago, arrange, grouped, hostOf, type AgentId, type Group, type Row, type SortBy } from '@/host-sessions/arrange'
import type { ListView } from '@/host-sessions/list-view'
import { MAX_TITLE, type HostInfo, type OtherHost } from '@/host-sessions/protocol'
import { cn } from '@/lib/utils'
import { HostFilter, HostItems, machinesOf, MachineTag, type Machine } from './hosts'
import { usePhone } from './phone'
import { PointMenu, type Point } from './point-menu'
import { useProfilesOn } from './profile-picker'
import { providerOf } from './providers'
import { NeedsDot, SessionMark } from './session-mark'
import { SessionRow, useRowLook, useShown } from './split-view'
import { useMarks } from './use-marks'

const TEST_ID = { terminal: 'terminal-item', here: 'session-item', ended: 'past-item' }
/** so long a finger rests on one for its menu */
const PRESS_MS = 450

function Meta({ row, now }: { row: Row; now: number }) {
  const { agents, where, tmux, fork, state, at, pinned, update } = row
  const time = ago(at, now)
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
      {agents > 0 && (
        <span className="flex items-center gap-0.5" title={`${agents} subagent${agents === 1 ? '' : 's'} at work`}>
          <Bot className="size-3" />
          {agents}
        </span>
      )}
      {pinned && state === 'needs' && <Pin className="size-3" aria-label="pinned" />}
      {update && (
        <span title={update.restart ? `Restarts with ${update.to}` : `${update.to} is ready. This one still runs ${update.from}.`} data-testid="has-update">
          <ArrowUpCircle className="size-3 text-brand" aria-label={`${update.to} is ready`} />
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

function Item({ row, title, on, login, now, naming, onSelect, onName }: { row: Row; title: string; /** the machine, when that isn't clear from where it is in the list */ on?: Machine; /** when it isn't the usual one */ login: string | null; now: number; naming: boolean; onSelect: (id: string) => void; onName: (title: string | null) => void }) {
  const look = useRowLook()
  const { active } = useShown()
  const needs = row.state === 'needs'
  const box = cn(
    'grid w-full grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg px-2 py-2 text-left transition-colors duration-150 hover:bg-muted/50 max-md:gap-x-3 max-md:rounded-xl max-md:px-2.5 max-md:py-2.5',
    look(row.id),
    needs && (row.id === active ? 'bg-level-warn/15 hover:bg-level-warn/15' : 'bg-level-warn/[0.07] hover:bg-level-warn/15'),
    ((row.hidden && row.state === 'recent') || row.host?.online === false) && 'opacity-55',
  )
  const parts = (name: ReactNode) => (
    <>
      <SessionMark row={row} />
      {name}
      <Meta row={row} now={now} />
      {/* as high without a text: that of a terminal comes a moment later */}
      <span className="col-span-2 col-start-2 mt-0.5 flex h-4.5 min-w-0 items-center gap-2 text-xs max-md:text-[13px] text-muted-foreground">
        <span className={cn('min-w-0 flex-1 truncate', needs && 'text-level-warn')}>{row.line?.text ?? (row.where === 'here' && 'Nothing said yet')}</span>
        {on && <MachineTag machine={on} className="*:last:max-w-24" />}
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
      {parts(<span className={cn('truncate text-sm max-md:text-base', row.unread && row.state === 'recent' && 'font-semibold')}>{title}</span>)}
    </button>
  )
}

const SORT_NAMES: Record<SortBy, string> = { project: 'By project', host: 'By host', time: 'By time' }
const SORT_ICONS: Record<SortBy, typeof Folder> = { project: Folder, host: Server, time: Clock3 }

interface ListControlsProps {
  view: ListView
  /** those there are on this host */
  agents: AgentId[]
  /** more than one: a machine can be chosen */
  machines: Machine[]
  /** the keys of what can be folded up */
  groups: string[]
  onView: (view: Partial<ListView>) => void
}

/** In what order the list is; on a phone it is beside the search. */
function SortMenu({ view, agents, machines, groups, onView }: ListControlsProps) {
  const phone = usePhone()
  const Icon = SORT_ICONS[view.sort]
  const open = groups.filter((k) => !view.closed.includes(k))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn('flex h-7 items-center gap-1.5 rounded-md px-2 transition-colors duration-150 outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted/60 aria-expanded:text-foreground', phone && 'h-11 shrink-0 gap-1 rounded-xl px-3')} title="How the list is sorted">
        <Icon className={cn('size-3.5', phone && 'size-4.5')} />
        <span className={cn(phone && 'sr-only')}>{SORT_NAMES[view.sort]}</span>
        <ChevronDown className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="phone-sheet w-52">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Sort the list</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={view.sort} onValueChange={(v) => onView({ sort: v as SortBy })}>
          {(Object.keys(SORT_NAMES) as SortBy[]).map((s) => {
            const Of = SORT_ICONS[s]
            return (
              <DropdownMenuRadioItem key={s} value={s}>
                <Of />
                {SORT_NAMES[s]}
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
          <ArrowDownUp className="size-3" />
          What needs you stays on top
        </DropdownMenuLabel>
        {groups.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={open.length === 0} onSelect={() => onView({ closed: [...view.closed, ...open] })}>
              <ChevronsDownUp />
              Collapse all
            </DropdownMenuItem>
            <DropdownMenuItem disabled={open.length === groups.length} onSelect={() => onView({ closed: view.closed.filter((k) => !groups.includes(k)) })}>
              <ChevronsUpDown />
              Expand all
            </DropdownMenuItem>
          </>
        )}
        {phone && machines.length > 1 && (
          <>
            <DropdownMenuSeparator />
            <HostItems machines={machines} value={view.host} onChange={(host) => onView({ host })} />
          </>
        )}
        {/* a row of its own for this would move the list under the finger */}
        {phone && view.agents.some((a) => agents.includes(a)) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onView({ agents: [] })}>
              <Bot />
              Show all agents
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Which agents are in the list, and in what order it is. */
function ListControls({ view, agents, machines, groups, onView }: ListControlsProps) {
  const phone = usePhone()
  const chosen = view.agents.filter((a) => agents.includes(a))
  return (
    <div className="mx-2 mb-1 flex shrink-0 flex-col gap-0.5">
      {agents.length > 1 && (
        <div role="group" aria-label="Agents in the list" className="flex gap-0.5">
          {agents.map((a) => {
            const { Mark, name } = providerOf(a)
            const on = chosen.includes(a)
            return (
              <button
                key={a}
                type="button"
                aria-pressed={on}
                aria-label={name}
                title={on ? `${name}: click to take it out` : chosen.length > 0 ? `${name} as well` : `Only ${name}`}
                onClick={() => onView({ agents: on ? chosen.filter((x) => x !== a) : [...chosen, a] })}
                className={cn('grid h-8 flex-1 place-items-center rounded-lg transition-[background-color,opacity] duration-150 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring max-md:h-11', on ? 'bg-secondary hover:bg-secondary' : chosen.length > 0 && 'opacity-45 hover:opacity-100')}
              >
                <Mark className="size-4 max-md:size-5" label={null} />
              </button>
            )
          })}
        </div>
      )}
      {!phone && (
        <div className="flex items-center text-xs text-muted-foreground">
          <SortMenu {...{ view, agents, machines, groups, onView }} />
          {machines.length > 1 && <HostFilter machines={machines} value={view.host} onChange={(host) => onView({ host })} />}
          {(chosen.length > 0 || view.host !== null) && (
            <button type="button" className="ml-auto shrink-0 rounded-md px-2 py-1 transition-colors duration-150 hover:text-foreground" onClick={() => onView({ agents: [], host: null })}>
              Show all
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** All sessions, wherever they run: those that wait for somebody, those at work, and the rest. */
export function SessionList({ rows: every, agents, view: wanted, host, others, onView, onSelect }: { rows: Row[]; agents: AgentId[]; view: ListView; host?: HostInfo; /** the other machines */ others: OtherHost[]; onView: (view: Partial<ListView>) => void; onSelect: (id: string) => void }) {
  const machines = machinesOf(host, others, every)
  // one that isn't there any more would leave nothing
  const view = machines.length > 1 && machines.some((m) => m.id === wanted.host) ? wanted : { ...wanted, host: null }
  const only = view.agents.filter((a) => agents.includes(a))
  const rows = every.filter((r) => (only.length === 0 || only.includes(r.agent)) && (view.host === null || hostOf(r) === view.host))
  const { open: shown, beside } = useShown()
  const profiles = useProfilesOn(others)
  const { mark, rename, naming } = useMarks()
  const reduce = useReducedMotion()
  const [find, setFind] = useState('')
  const [all, setAll] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const { needs, pinned, working, recent, older, hidden: away } = arrange(rows, { find, all, hidden, open: [...shown, ...(renaming ? [renaming] : [])] })
  const now = Date.now()
  const finding = find.trim() !== ''
  // a machine where nothing was done yet is there as well, unless somebody looks for something
  const groups = grouped(recent, view.sort, host?.name, finding || only.length > 0 ? others.filter((o) => recent.some((r) => hostOf(r) === o.id)) : others.filter((o) => view.host === null || o.id === view.host))
  const machineOf = (id: string) => machines.find((m) => m.id === id)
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

  const group = ({ key, title, rows: list, host: its }: Group, look: { warn?: boolean; count?: boolean; icon?: ReactNode; byHost?: boolean } = {}) => {
    if (list.length === 0 && !its) return null
    const note = its && (!its.online ? 'offline' : list.length === 0 ? 'nothing yet' : null)
    // whoever looks for one finds it, wherever it is
    const closed = !finding && view.closed.includes(key)
    const unread = closed && list.some((r) => r.unread && r.state === 'recent')
    return (
      <section key={key} aria-label={title}>
        <motion.h2 layout={moves ? 'position' : false} transition={MOVE} className="pt-1.5 text-xs font-medium">
          <button
            type="button"
            aria-expanded={!closed}
            disabled={finding || list.length === 0}
            title={key.startsWith('/') ? key : its && !its.online ? its.why : undefined}
            onClick={() => onView({ closed: closed ? view.closed.filter((k) => k !== key) : [...view.closed, key] })}
            className={cn(
              'group/fold flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left transition-colors duration-150 outline-none enabled:hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring max-md:h-11 max-md:px-2.5 max-md:text-[13px]',
              look.warn ? 'text-level-warn' : 'text-muted-foreground enabled:hover:text-foreground',
              // what is open beside the list is in here
              closed && !look.warn && list.some((r) => shown.includes(r.id)) && 'text-foreground',
            )}
          >
            {look.icon}
            <span className="truncate">{title}</span>
            {unread && <span className="size-1.5 shrink-0 rounded-full bg-brand" role="img" aria-label="something new" />}
            <span className="ml-auto flex shrink-0 items-center gap-1 pl-2 font-normal tabular-nums">
              {note ?? ((look.count || closed) && list.length)}
              {!finding && list.length > 0 && <ChevronDown className={cn('size-3.5 opacity-50 transition-[rotate,opacity] duration-150 group-hover/fold:opacity-100', closed && '-rotate-90')} aria-hidden />}
            </span>
          </button>
        </motion.h2>
        <ul className="flex flex-col gap-0.5">
          {(closed ? [] : list).map((r) => (
            <motion.li key={r.id} {...(moves ? { layout: 'position' as const, layoutId: r.id } : { layout: false })} transition={MOVE}>
              <SessionRow id={r.id} title={r.title} quiet={renaming === r.id}>
                <Item
                  row={r}
                  title={naming?.id === r.id ? naming.title : r.title}
                  // under the heading of its machine it is clear
                  on={machines.length > 1 && !look.byHost ? machineOf(hostOf(r)) : undefined}
                  login={providerOf(r.agent).features.profiles && r.profile && profiles(r.host?.id).length > 1 && r.profile !== profiles(r.host?.id)[0].name ? r.profile : null}
                  now={now}
                  naming={renaming === r.id}
                  onSelect={onSelect}
                  onName={(title) => {
                    setRenaming(null)
                    if (title) rename({ agent: r.agent, id: r.id, title })
                  }}
                />
              </SessionRow>
            </motion.li>
          ))}
        </ul>
      </section>
    )
  }
  const first = [...needs, ...pinned, ...working, ...(groups[0]?.rows ?? [])][0]
  const phone = usePhone()
  const controls = { view, agents, machines, onView, groups: [...(needs.length > 0 ? ['needs'] : []), ...(pinned.length > 0 ? ['pinned'] : []), ...(working.length > 0 ? ['working'] : []), ...groups.filter((g) => g.rows.length > 0).map((g) => g.key)] }
  const iconOf = (g: Group) => {
    if (view.sort === 'time') return undefined
    const its = view.sort === 'host' ? machineOf(g.host?.id ?? '') : undefined
    return its ? <HostMark os={its.os} state={its.state} /> : <Folder className="size-3" />
  }
  return (
    <>
      <div className="mx-2 mt-2 mb-1 flex shrink-0 gap-1">
        <div className="relative min-w-0 flex-1">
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
            className="h-8 w-full rounded-lg bg-foreground/[0.045] pr-2 pl-8 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:h-11 max-md:rounded-xl max-md:text-base"
          />
        </div>
        {phone && <SortMenu {...controls} />}
      </div>
      <ListControls {...controls} />
      <motion.div
        layoutScroll
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 max-md:pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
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
          {group({ key: 'needs', title: 'Needs you', rows: needs }, { warn: true, count: true })}
          {group({ key: 'pinned', title: 'Pinned', rows: pinned }, { icon: <Pin className="size-3" /> })}
          {group({ key: 'working', title: 'Working', rows: working }, { count: true })}
          {groups.map((g) => group(g, { icon: iconOf(g), byHost: view.sort === 'host' }))}
        </LayoutGroup>
        {!first && <p className="enter-fade px-2 py-6 text-center text-sm text-muted-foreground">{finding ? 'No session says that.' : 'No sessions yet.'}</p>}
        {!finding && (older > 0 || all || away > 0) && (
          <div className="flex justify-center gap-4 pt-2.5 text-xs text-muted-foreground [&_button]:rounded-sm [&_button]:py-1 max-md:text-sm max-md:[&_button]:min-h-11 max-md:[&_button]:px-2 [&_button]:transition-colors [&_button:hover]:text-foreground">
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
            {(at.where !== 'terminal' || at.tmux) && at.host?.online !== false && (
              <>
                {!shown.includes(at.id) && <DropdownMenuSeparator />}
                <DropdownMenuItem onSelect={() => setRenaming(at.id)}>
                  <Pencil />
                  Rename
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuItem disabled={at.host?.online === false} onSelect={() => mark({ agent: at.agent, id: at.id, marks: { pinned: !at.pinned } })}>
              {at.pinned ? <PinOff /> : <Pin />}
              {at.pinned ? 'Unpin' : 'Pin'}
            </DropdownMenuItem>
            {at.state === 'recent' && (
              <DropdownMenuItem disabled={at.host?.online === false} onSelect={() => mark({ agent: at.agent, id: at.id, marks: { hidden: !at.hidden } })}>
                {at.hidden ? <Eye /> : <EyeOff />}
                {at.hidden ? 'Show again' : 'Hide'}
              </DropdownMenuItem>
            )}
          </PointMenu>
        )}
      </motion.div>
    </>
  )
}

const MOVE = { type: 'spring', duration: 0.35, bounce: 0 } as const

/** At the top of the page: who waits for somebody, and how many are at work. */
export function Activity({ rows, active, short = false, onSelect }: { rows: Row[]; active: string | null; /** without the name of the one that waits */ short?: boolean; onSelect: (id: string) => void }) {
  const { needs } = arrange(rows)
  const working = rows.filter((r) => r.state === 'working').length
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
            title={`Go to ${go.title}`}
          >
            <NeedsDot />
            <span className="truncate">{needs.length > 1 ? `${needs.length} need you` : `${short ? '1' : first.title} needs you`}</span>
          </button>
        )}
        {working > 0 ? (
          <span className={cn('hidden shrink-0 items-center gap-2 tabular-nums', first ? '@2xs:flex' : '@[5.5rem]:flex')}>
            {!first && <span className="size-1.5 rounded-full bg-level-info motion-safe:animate-pulse" aria-hidden />}
            {working} working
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
