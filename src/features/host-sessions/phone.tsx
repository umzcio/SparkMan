import { ChevronLeft, Ellipsis, MessageSquareText, Pencil, Plus, Search, type LucideIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { MAX_TITLE } from '@/host-sessions/protocol'
import { openCommandMenu } from '@/components/command-menu'
import { MobileMenu } from '@/components/mobile-nav'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useMedia } from '@/lib/use-media'
import { NeedsDot } from './session-mark'

/** A phone has room for the list or for one conversation, one row above it, and buttons for a thumb. As `max-md:` in the classes. */
export const usePhone = () => useMedia('(width < 48rem)')

/** What a conversation has in the menu at the top of a phone. */
export interface PhoneAction {
  key: string
  icon: LucideIcon
  label: string
  note?: string
  disabled?: boolean
  onSelect: () => void
}
export interface PhoneMenu {
  /** below its name */
  line: string
  /** something of it is at work in the background */
  busy?: boolean
  actions: PhoneAction[]
}

/** Where the open conversation puts it; null where it has rows of its own for that. */
export const PhoneMenuTarget = createContext<((menu: PhoneMenu | null) => void) | null>(null)

/** Tells the top of the page what it has. Returns whether that shows it: otherwise the conversation does so itself. */
export function usePhoneMenu(menu: PhoneMenu | null): boolean {
  const put = useContext(PhoneMenuTarget)
  const latest = useRef(menu)
  latest.current = menu
  // what it does changes with every answer, what it looks like hardly ever
  const looks = menu && JSON.stringify([menu.line, menu.busy, menu.actions.map((a) => [a.key, a.label, a.note, a.disabled])])
  useEffect(() => {
    const now = latest.current
    put?.(now && { ...now, actions: now.actions.map((a) => ({ ...a, onSelect: () => latest.current?.actions.find((x) => x.key === a.key)?.onSelect() })) })
  }, [put, looks])
  useEffect(() => () => put?.(null), [put])
  return put !== null
}

/** Right above the message box, in reach of the thumb: what waits for an answer goes there. */
export const AskDock = createContext<HTMLElement | null>(null)

const Row = ({ children }: { children: ReactNode }) => (
  <header className="flex h-13 shrink-0 items-center gap-0.5 border-b px-1.5 max-md:relative max-md:top-(--seen-top,0px)" data-testid="phone-header">
    {children}
  </header>
)

export function ListHeader({ children, onNew }: { children?: ReactNode; /** left out when no agent is there */ onNew?: () => void }) {
  return (
    <Row>
      <MobileMenu className="size-11 [&_svg]:size-5" />
      <h1 className="min-w-0 flex-1 truncate pl-1 text-lg font-semibold tracking-tight">SparkCode</h1>
      {children}
      {onNew && (
        <button type="button" onClick={onNew} aria-label="New session" className="group/new grid size-11 shrink-0 place-items-center rounded-xl outline-none">
          <span className="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground transition-[scale] duration-150 group-active/new:scale-95 group-focus-visible/new:ring-3 group-focus-visible/new:ring-ring/50">
            <Plus className="size-5" />
          </span>
        </button>
      )}
    </Row>
  )
}

export function ChatHeader({ title, mark, host, line, menu, othersNeed, onBack, onNew, onPrompts, onRename }: { title: string; mark: ReactNode; /** the machine it runs on, when there are several */ host?: string; /** until the conversation has one of its own */ line: string; menu: PhoneMenu | null; othersNeed: boolean; onBack: () => void; onNew: () => void; onPrompts: () => void; /** left out when it can't have another name */ onRename?: (title: string) => void }) {
  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  // once the menu is gone: what it opens would lose the focus to it again
  const next = useRef<(() => void) | null>(null)
  const actions: PhoneAction[] = [
    { key: 'prompts', icon: MessageSquareText, label: 'Prompts', onSelect: onPrompts },
    { key: 'new', icon: Plus, label: 'New session', onSelect: onNew },
    ...(menu?.actions ?? []),
    ...(onRename ? [{ key: 'rename', icon: Pencil, label: 'Rename', onSelect: () => setRenaming(true) }] : []),
    { key: 'search', icon: Search, label: 'Search SparkMan', note: 'Pages, nodes and models', onSelect: openCommandMenu },
  ]
  return (
    <Row>
      <Button variant="ghost" size="icon" className="relative size-11 rounded-xl" onClick={onBack} aria-label={othersNeed ? 'Sessions: another one needs you' : 'Sessions'} data-testid="back-to-sessions">
        <ChevronLeft className="size-5" />
        {othersNeed && <NeedsDot className="absolute top-2 right-2 size-2" />}
      </Button>
      <button type="button" onClick={() => setOpen(true)} className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1 text-left outline-none active:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring">
        {mark}
        <span className="min-w-0 flex-1">
          <h1 className="truncate text-[15px] leading-tight font-semibold">{title}</h1>
          <span className="block truncate text-xs text-muted-foreground tabular-nums" data-testid="phone-line">{[...(host ? [host] : []), menu?.line ?? line].join(' · ')}</span>
        </span>
      </button>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="relative size-11 rounded-xl" aria-label="More">
            <Ellipsis className="size-5" />
            {menu?.busy && <span className="absolute top-2 right-2 size-2 rounded-full bg-level-info" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="phone-sheet"
          onCloseAutoFocus={(e) => {
            if (!next.current) return
            e.preventDefault()
            next.current()
            next.current = null
          }}
        >
          {actions.map(({ key, icon: Icon, label, note, disabled, onSelect }) => (
            <DropdownMenuItem key={key} disabled={disabled} onSelect={() => (next.current = onSelect)} className="gap-3.5 px-3 py-1.5">
              <Icon className="size-5" />
              <span className="min-w-0 flex-1">
                {label}
                {note && <span className="block truncate text-[13px] text-muted-foreground">{note}</span>}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {onRename && <RenameDialog key={String(renaming)} title={title} open={renaming} onOpenChange={setRenaming} onRename={onRename} />}
    </Row>
  )
}

function RenameDialog({ title, open, onOpenChange, onRename }: { title: string; open: boolean; onOpenChange: (open: boolean) => void; onRename: (title: string) => void }) {
  const [name, setName] = useState(title)
  const to = name.trim()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!to) return
            onOpenChange(false)
            if (to !== title) onRename(to)
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename the session</DialogTitle>
            <DialogDescription className="sr-only">What it is called in the list.</DialogDescription>
          </DialogHeader>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_TITLE} aria-label="New name" className="h-11 text-base" autoFocus />
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className="h-11" disabled={!to}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
