import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { toast } from 'sonner'
import type { Row } from '@/host-sessions/arrange'
import { boxes, idsIn } from '@/host-sessions/layout'
import { MAX_VIEW_NAME, type SavedView, type ViewBody } from '@/host-sessions/protocol'
import { nameFor, openNow, sameView, stateOf, tabKey, tmuxIn, type TabState } from '@/host-sessions/saved-views'
import { treeOf, type Open } from '@/host-sessions/split'
import { viewsApi } from '@/host-sessions/views-api'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { PointMenu, type Point } from './point-menu'

const KEYS = 9
const mac = /Mac|iPhone|iPad/.test(navigator.platform)
/** in the Mac app; a browser has tabs of its own on Cmd and a digit */
const cmd = () => mac && window.sparkmanApp !== undefined
const keyName = (n: number) => (cmd() ? `⌘${n}` : mac ? `⌃${n}` : `Ctrl+${n}`)

const KEY = ['views']

/** A saved view, and what it shows by now. */
export interface Tab {
  view: SavedView
  open: SavedView['open']
}

/** The saved views, and which of them is on screen. `was`: the tab somebody was in. */
export function useSavedViews(open: Open, rows: Row[], was: string | undefined) {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: KEY, queryFn: viewsApi.list, retry: false, staleTime: 30_000 })
  const tabs = useMemo(() => data?.map((view): Tab => ({ view, open: openNow(view, rows) })), [data, rows])
  const here = tabs?.filter((t) => sameView(t.open, open)) ?? []
  const current = here.find((t) => t.view.id === was) ?? here.at(0) ?? tabs?.find((t) => t.view.id === was)
  const done = {
    // one after the other: each answers with the whole list
    scope: { id: 'views' },
    onSuccess: (all: SavedView[]) => void qc.setQueryData(KEY, all),
    onError: (e: Error) => {
      toast.error(e.message)
      void qc.invalidateQueries({ queryKey: KEY })
    },
  }
  const save = useMutation({ mutationFn: viewsApi.save, ...done })
  const remove = useMutation({ mutationFn: viewsApi.remove, ...done })
  return {
    tabs,
    current,
    /** something else is on screen than was saved */
    changed: current !== undefined && here.length === 0,
    /** `to.open` with what runs in it */
    change: ({ view }: Tab, to: Partial<ViewBody>) => {
      const next = { ...view, ...to, ...(to.open ? { tmux: tmuxIn(to.open, rows, view.tmux) } : {}) }
      qc.setQueryData<SavedView[]>(KEY, (all) => {
        if (!all) return all
        const { at, ...now } = next
        const rest = all.filter((v) => v.id !== view.id)
        return rest.toSpliced(at ?? all.findIndex((v) => v.id === view.id), 0, now)
      })
      save.mutate(next)
    },
    add: (body: ViewBody, then?: (id: string | undefined) => void) =>
      save.mutate({ ...body, tmux: body.tmux ?? tmuxIn(body.open, rows) }, { onSuccess: (all) => then?.(all.at(body.at ?? -1)?.id) }),
    remove: ({ view }: Tab) => remove.mutate(view.id),
  }
}
export type SavedViews = ReturnType<typeof useSavedViews>

const DOT: Record<TabState, string> = { needs: 'bg-level-warn', new: 'bg-brand', working: 'bg-level-info motion-safe:animate-pulse', quiet: 'bg-muted-foreground/30' }
const SAYS: Record<TabState, string> = { needs: 'needs you', new: 'something new', working: 'working', quiet: '' }
const Dot = ({ state, className }: { state: TabState; className?: string }) => <span className={cn('size-1.5 shrink-0 rounded-full', DOT[state], className)} aria-hidden />

/** What is where, small. */
function Picture({ open, rows }: { open: Open; rows: Row[] }) {
  const tree = treeOf(open)
  if (!tree) return null
  const share = (n: number) => `${n * 100}%`
  return (
    <div className="relative h-24" data-testid="view-picture">
      {[...boxes(tree).panes].map(([id, { x, y, w, h }]) => {
        const row = rows.find((r) => r.id === id)
        const state = row ? stateOf([row]) : 'quiet'
        return (
          <div key={id} className="absolute p-0.5" style={{ left: share(x[0]), top: share(y[0]), width: share(w[0]), height: share(h[0]) }}>
            <div className="h-full overflow-hidden rounded-md bg-foreground/[0.08] px-2 py-1.5 text-xs leading-4">
              <div className="flex items-center gap-1.5">
                <Dot state={state} />
                <span className="truncate">{row?.title ?? 'Session'}</span>
              </div>
              {SAYS[state] && <div className="truncate pl-3 text-[11px] text-muted-foreground">{SAYS[state]}</div>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function SaveView({ open, rows, many, onSave }: { open: SavedView['open']; rows: Row[]; many: number; onSave: (name: string) => void }) {
  const [name, setName] = useState(() => nameFor(open, rows))
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        onSave(name.trim() || nameFor(open, rows))
      }}
    >
      <p className="font-medium">Save this view</p>
      <Picture open={open} rows={rows} />
      <Input aria-label="Name of the view" value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_VIEW_NAME} autoFocus onFocus={(e) => e.target.select()} autoComplete="off" />
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground">{many < KEYS && `Opens with ${keyName(many + 1)}`}</span>
        <Button type="submit" size="sm">
          Save
        </Button>
      </div>
    </form>
  )
}

/** so far the pointer goes before it is a drag, and not a click */
const FAR = 6
const MOVE = { type: 'spring', duration: 0.3, bounce: 0 } as const

/** At the top of the page: a click, or its key, puts a saved view on the screen. */
export function ViewTabs({ views, open, rows, off, onGo }: { views: SavedViews; open: Open; rows: Row[]; /** a dialog has the keys */ off: boolean; onGo: (tab: { id: string; open: Open }) => void }) {
  const { tabs, current, changed, change, add, remove } = views
  const [saving, setSaving] = useState(false)
  const [naming, setNaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<(Point & { id: string }) | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  /** the order while somebody drags one */
  const [drag, setDrag] = useState<{ id: string; order: string[] } | null>(null)
  const pressed = useRef<{ id: string; x: number; moved: boolean } | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()
  const { session } = open
  const now = session === undefined ? null : { ...open, session }

  const onKey = useRef<(e: KeyboardEvent) => void>(() => undefined)
  onKey.current = (e) => {
    const n = tabKey(e, cmd())
    const tab = n === null ? undefined : tabs?.at(n - 1)
    if (!tab || off || document.querySelector('[role=dialog][aria-modal=true], [data-slot=dialog-content]')) return
    e.preventDefault()
    setNaming(null)
    onGo({ id: tab.view.id, open: tab.open })
  }
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey.current(e)
    // before a terminal or a list takes it
    window.addEventListener('keydown', listen, true)
    return () => window.removeEventListener('keydown', listen, true)
  }, [])

  if (!tabs) return null
  const shown = drag ? drag.order.flatMap((id) => tabs.find((t) => t.view.id === id) ?? []) : tabs
  const inMenu = tabs.find((t) => t.view.id === menu?.id)
  const place = tabs.findIndex((t) => t === inMenu)

  const onMove = (e: PointerEvent) => {
    const { current: p } = pressed
    if (!p || !strip.current || (!p.moved && Math.abs(e.clientX - p.x) < FAR)) return
    p.moved = true
    const order = drag?.order ?? tabs.map((t) => t.view.id)
    const x = e.clientX - strip.current.getBoundingClientRect().left + strip.current.scrollLeft
    const others = [...strip.current.querySelectorAll<HTMLElement>('[data-view]')].filter((el) => el.dataset.view !== p.id)
    // where they are going to be, not where they are on the way there
    const to = others.filter((el) => el.offsetLeft + el.offsetWidth / 2 < x).length
    setDrag({ id: p.id, order: order.filter((id) => id !== p.id).toSpliced(to, 0, p.id) })
  }
  const onUp = () => {
    if (drag) {
      const tab = tabs.find((t) => t.view.id === drag.id)
      const at = drag.order.indexOf(drag.id)
      if (tab && tabs.indexOf(tab) !== at) change(tab, { at })
    }
    setDrag(null)
    // the click comes after this
    const { current: p } = pressed
    setTimeout(() => pressed.current === p && (pressed.current = null))
  }
  const drop = (tab: Tab) => {
    const at = tabs.indexOf(tab)
    const { id: _, ...body } = tab.view
    remove(tab)
    toast(`Removed “${body.name}”`, { action: { label: 'Undo', onClick: () => add({ ...body, at: Math.min(at, tabs.length - 1) }) } })
  }

  return (
    <nav className="flex min-w-0 items-center gap-0.5" aria-label="Saved views" data-testid="view-tabs">
      <div ref={strip} className="relative flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
        {shown.map((tab) => {
          const { id, name } = tab.view
          const n = tabs.indexOf(tab) + 1
          const on = tab === current
          const state = stateOf(rows.filter((r) => idsIn(treeOf(tab.open)).includes(r.id)))
          return (
            <HoverCard key={id} openDelay={450} closeDelay={60} {...(on || drag || naming || menuOpen ? { open: false } : {})}>
              <HoverCardTrigger asChild>
                <motion.div
                  layout={drag && !reduce ? 'position' : false}
                  transition={MOVE}
                  data-view={id}
                  data-state-of={state}
                  className={cn(
                    'relative flex h-8 min-w-14 shrink items-center rounded-lg text-sm font-medium transition-colors duration-150 select-none',
                    on ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                    drag?.id === id && 'z-10 opacity-80',
                  )}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setMenu({ n: (menu?.n ?? 0) + 1, x: e.clientX, y: e.clientY, id })
                    setMenuOpen(true)
                  }}
                >
                  {naming === id ? (
                    <NameField
                      name={name}
                      onDone={(to) => {
                        setNaming(null)
                        if (to && to !== name) change(tab, { name: to })
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="flex h-full min-w-0 items-center gap-2 rounded-lg px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      aria-current={on || undefined}
                      aria-label={[name, SAYS[state]].filter(Boolean).join(', ')}
                      aria-keyshortcuts={n <= KEYS ? `${cmd() ? 'Meta' : 'Control'}+${n}` : undefined}
                      onClick={() => !pressed.current?.moved && onGo({ id, open: tab.open })}
                      onDoubleClick={() => setNaming(id)}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return
                        pressed.current = { id, x: e.clientX, moved: false }
                        if (e.pointerType === 'mouse') e.currentTarget.setPointerCapture(e.pointerId)
                      }}
                      onPointerMove={onMove}
                      onPointerUp={onUp}
                      onPointerCancel={onUp}
                    >
                      <Dot state={state} />
                      <span className="truncate">{name}</span>
                      {n <= KEYS && !(on && changed) && <kbd className={cn('hidden shrink-0 font-mono text-[11px] font-normal text-muted-foreground', tabs.length > 5 ? '2xl:inline' : 'xl:inline')}>{keyName(n)}</kbd>}
                    </button>
                  )}
                  {on && changed && now && naming !== id && (
                    <button
                      type="button"
                      className="enter-fade mr-1.5 h-5 shrink-0 rounded-md bg-foreground px-1.5 text-[11px] font-medium text-background outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      title={`Keep what is on the screen now in “${name}”. A click on the name brings back what was saved.`}
                      onClick={() => change(tab, { open: now })}
                    >
                      Update
                    </button>
                  )}
                </motion.div>
              </HoverCardTrigger>
              <HoverCardContent align="start" sideOffset={8} className="w-72">
                <Picture open={tab.open} rows={rows} />
              </HoverCardContent>
            </HoverCard>
          )
        })}
      </div>
      {now && (
        <Popover open={saving} onOpenChange={setSaving}>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size={tabs.length > 0 ? 'icon' : 'sm'} className={cn('shrink-0 text-muted-foreground', tabs.length > 0 && 'size-8')} aria-label="Save this view" title="Save what is on the screen as a tab">
              <Plus />
              {tabs.length === 0 && 'Save view'}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" sideOffset={8} className="w-72 p-3.5">
            <SaveView
              open={now}
              rows={rows}
              many={tabs.length}
              onSave={(name) => {
                setSaving(false)
                add({ name, open: now }, (id) => id && onGo({ id, open: now }))
              }}
            />
          </PopoverContent>
        </Popover>
      )}
      {menu && inMenu && (
        <PointMenu at={menu} open={menuOpen} onOpenChange={setMenuOpen} label={inMenu.view.name}>
          <DropdownMenuItem onSelect={() => setNaming(menu.id)}>
            <Pencil />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!now || sameView(inMenu.open, open)} onSelect={() => now && change(inMenu, { open: now })}>
            <RefreshCw />
            Update to what’s on the screen
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={place === 0} onSelect={() => change(inMenu, { at: place - 1 })}>
            <ArrowLeft />
            Move left
          </DropdownMenuItem>
          <DropdownMenuItem disabled={place === tabs.length - 1} onSelect={() => change(inMenu, { at: place + 1 })}>
            <ArrowRight />
            Move right
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => drop(inMenu)}>
            <Trash2 />
            Remove this tab
          </DropdownMenuItem>
        </PointMenu>
      )}
    </nav>
  )
}

function NameField({ name, onDone }: { name: string; onDone: (to: string | null) => void }) {
  const [text, setText] = useState(name)
  const field = useRef<HTMLInputElement>(null)
  const over = useRef(false)
  const done = (to: string | null) => {
    if (over.current) return
    over.current = true
    onDone(to)
  }
  useEffect(() => field.current?.select(), [])
  return (
    <input
      ref={field}
      aria-label="Name of the view"
      className="mx-2.5 w-36 border-b border-muted-foreground bg-transparent outline-none"
      value={text}
      maxLength={MAX_VIEW_NAME}
      autoComplete="off"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => done(text.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done(text.trim())
        else if (e.key === 'Escape') done(null)
      }}
    />
  )
}
