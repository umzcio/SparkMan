import { ArrowUp, CornerDownRight, FileText, Paperclip, Plus, Square, SquareTerminal, X } from 'lucide-react'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Attachment } from '@/host-sessions/attachments'
import { changeDraft, putBack } from '@/host-sessions/drafts'
import type { SlashCommandInfo } from '@/host-sessions/protocol'
import { asQuote } from '@/host-sessions/quotes'
import { commandIn, isShell, toSend } from '@/host-sessions/shell'
import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/format'
import { useCoarsePointer } from '@/lib/use-coarse-pointer'
import { cn } from '@/lib/utils'
import { useMessageBox } from './message-box'
import { usePhone } from './phone'
import { useProvider } from './providers'
import { SmallBox } from './split-view'
import type { Attachments } from './use-attachments'
import { useDraft } from './use-draft'

export interface MenuCommand extends SlashCommandInfo {
  skill: boolean
}

const names = (c: MenuCommand) => [c.name, ...(c.aliases ?? [])].map((n) => n.toLowerCase())

/** Filter commands for the text typed after "/": names that begin with it, then aliases that do, then what is about it. */
export function matchCommands(commands: MenuCommand[], query: string): MenuCommand[] {
  const q = query.toLowerCase()
  const rank = (c: MenuCommand) => {
    const [name, ...aliases] = names(c)
    if (name.startsWith(q)) return 0
    if (aliases.some((n) => n.startsWith(q))) return 1
    return names(c).some((n) => n.includes(q)) || c.description.toLowerCase().includes(q) ? 2 : 3
  }
  const ranked = commands.map((c) => [rank(c), c] as const)
  return [0, 1, 2].flatMap((r) => ranked.flatMap(([its, c]) => (its === r ? [c] : [])))
}

/** Enter sends what was typed when that is a command, or when no name begins with it: a list that only knows something similar doesn't change it. */
export function sendsAsTyped(matches: MenuCommand[], query: string): boolean {
  const q = query.toLowerCase()
  return matches.some((c) => names(c).includes(q)) || !matches.some((c) => names(c).some((n) => n.startsWith(q)))
}

/** With the arrow keys the marked one can be out of sight. */
const showActive = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

/** The row below the message box: what the session runs as, and with. */
export function SessionBar({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-0.5 px-0.5 pt-1 @roomy:gap-1 @roomy:px-1" data-testid="session-bar">
      {children}
    </div>
  )
}

/** Beside a message box with a command in it. */
export function ShellHint({ name, host }: { name: string; host?: { name: string } }) {
  return (
    <span className="enter-fade flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" data-testid="shell-hint">
      <SquareTerminal className="size-3.5 shrink-0" />
      <span className="truncate">
        Runs in the shell{host ? ` on ${host.name}` : ''}
        <span className="max-md:hidden">. {name} sees what it prints.</span>
      </span>
    </span>
  )
}

/** The pictures and files that go along with a message. */
export function AttachmentList({ attachments }: { attachments: Attachments }) {
  const { items } = attachments
  if (items.length === 0) return null
  return (
    <div className="flex flex-wrap gap-2 px-3 pt-3" data-testid="attachments">
      {items.map((a) => (
        <div key={a.id} className="enter-pop relative flex h-14 max-w-56 items-center overflow-hidden rounded-md border" title={a.name}>
          {a.kind === 'image' ? (
            <img src={a.url} alt={a.name} className="size-14 object-cover" />
          ) : (
            <span className="flex min-w-0 items-center gap-2 py-1 pr-8 pl-2.5 text-xs">
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span className="block truncate">{a.name}</span>
                <span className="block text-muted-foreground">{formatBytes(a.size)}</span>
              </span>
            </span>
          )}
          <button
            type="button"
            onClick={() => attachments.remove(a.id)}
            className="absolute top-0.5 right-0.5 grid size-5 place-items-center rounded-full bg-background/90 text-muted-foreground hover:text-foreground"
            aria-label={`Remove ${a.name}`}
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  )
}

const NONE: string[] = []

/** Whether a box that comes on screen gets the keyboard: not the one beside the conversation somebody is in. */
export const TakesKeyboard = createContext(true)

export function Composer({
  sessionId, running, commands, suggestion, attachments, placeholder, blocked, bar, earlier = NONE, shell = true, onTakeBack, onSend, onStop,
}: {
  sessionId: string
  running: boolean
  commands: MenuCommand[]
  suggestion: string | null
  attachments: Attachments
  /** what the empty box says, instead of how to write to a session here */
  placeholder?: string
  /** why nothing can be sent right now; what is written stays */
  blocked?: string
  /** the row below the box: what the session runs as, and with */
  bar?: ReactNode
  /** what was sent before, the latest last: arrow up in the empty box goes back through it */
  earlier?: string[]
  /** a message that begins with `!` runs in the shell */
  shell?: boolean
  /** there are messages that still wait, and arrow up brings those back first */
  onTakeBack?: () => void
  /** settles once the host has the message; it comes back into the box when that fails */
  onSend: (text: string, attached: Attachment[]) => Promise<unknown>
  onStop: () => void
}) {
  const inFront = useContext(TakesKeyboard)
  // on a touch screen the keyboard would cover half of what somebody came to read
  const touch = useCoarsePointer()
  const first = inFront && !touch
  const small = useContext(SmallBox)
  const phone = usePhone()
  /** somebody is at the box, or was a moment ago: what they tap next must not move away under the finger */
  const [writing, setWriting] = useState(false)
  const leaving = useRef(0)
  useEffect(() => () => window.clearTimeout(leaving.current), [])
  const { name, accent, host } = useProvider()
  const { text } = useDraft(sessionId)
  const setText = (next: string) => changeDraft(sessionId, () => ({ text: next }))
  const { items } = attachments
  /** the one somebody went to in the list; until then it is the first */
  const [active, setActive] = useState<number | null>(null)
  const [menuDismissed, setMenuDismissed] = useState(text !== '')
  const box = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  /** which of the earlier messages stands in the box, as it was sent */
  const [recalled, setRecalled] = useState<number | null>(null)

  /** where the cursor goes along with a text that wasn't typed */
  const [placed, setPlaced] = useState(() => (first && text ? { caret: text.length } : null))
  // together with the text: a frame later, it would jump back in what somebody typed meanwhile
  useLayoutEffect(() => {
    const el = box.current
    if (!el || !placed) return
    el.focus()
    el.setSelectionRange(placed.caret, placed.caret)
    if (placed.caret === el.value.length) el.scrollTop = el.scrollHeight
    // a menu that closes can take the focus along
    const frame = requestAnimationFrame(() => el.focus())
    return () => cancelAnimationFrame(frame)
  }, [placed])

  /** With the cursor behind the first `caret` characters. */
  const write = (next: string, caret = next.length) => {
    setText(next)
    setMenuDismissed(true)
    setRecalled(null)
    setPlaced({ caret })
  }
  // its first line, not the end of what was being written
  useLayoutEffect(() => {
    if (small && box.current) box.current.scrollTop = 0
  }, [small])
  const now = useRef({ text, write })
  now.current = { text, write }
  const { register } = useMessageBox()
  useEffect(() => {
    register({
      text: () => now.current.text,
      insert: (added) => {
        const { text: all, write: put } = now.current
        const { selectionStart: from, selectionEnd: to } = box.current ?? { selectionStart: all.length, selectionEnd: all.length }
        const before = all.slice(0, from)
        const start = before && !/\s$/.test(before) ? `${before} ${added}` : before + added
        put(start + all.slice(to), start.length)
      },
      quote: (said) => {
        const { text: all, write: put } = now.current
        // an empty line on both sides: without one, the answer would be part of the quote
        put(`${all.trim() ? `${all.trimEnd()}\n\n` : ''}${asQuote(said)}\n\n`)
      },
      putBack: (back) => {
        if (!box.current) return false
        const { text: all, write: put } = now.current
        put([back, all].filter((t) => t.trim()).join('\n'), back.length)
        return true
      },
    })
    return () => register(null)
  }, [register])

  /** Arrow up and down in the box, as in a terminal; says whether they were meant for this. */
  const walk = (key: string, el: HTMLTextAreaElement): boolean => {
    const recall = (n: number) => {
      write(earlier[n])
      setRecalled(n)
    }
    // somebody who changed something, or went into the text, moves around in it
    const at = recalled !== null && text === earlier[recalled] && el.selectionStart === text.length ? recalled : null
    if (key === 'ArrowUp') {
      if (!text && onTakeBack) onTakeBack()
      else if (!text && earlier.length > 0) recall(earlier.length - 1)
      else if (at !== null) recall(Math.max(0, at - 1))
      else return false
      return true
    }
    if (at === null) return false
    if (at + 1 < earlier.length) recall(at + 1)
    else write('')
    return true
  }

  const slash = /^\/(\S*)$/.exec(text)
  const matches = slash ? matchCommands(commands, slash[1]) : []
  const menuOpen = !!slash && !menuDismissed && matches.length > 0 && !small
  const activeIdx = Math.min(active ?? 0, Math.max(0, matches.length - 1))

  /** what is in the box is a command, not a message */
  const command = shell && items.length === 0 && isShell(text)
  const submit = () => {
    const t = toSend(text, items.length > 0, shell)
    if (empty || blocked) return
    changeDraft(sessionId, () => ({ text: '', items: [] }))
    // the reason is on screen already; what was typed in the meantime stays below it
    onSend(t, items).catch(() => putBack(sessionId, { text: t, items }))
  }

  const pick = (c: MenuCommand) => {
    setText(`/${c.name} `)
    setMenuDismissed(true)
    box.current?.focus()
  }

  const empty = items.length === 0 && (command ? commandIn(text) === null : !text.trim())
  /** on a phone, the empty box is one line until somebody taps it */
  const slim = phone && !small && !writing && text === '' && items.length === 0
  return (
    <div className="relative px-2 pb-1.5 md:px-4 md:pb-2" data-box={small ? 'small' : slim ? 'slim' : 'full'}>
      {menuOpen && (
        <ul
          role="listbox"
          id="slash-menu"
          aria-label="Commands"
          className="absolute inset-x-2 bottom-full z-10 mb-1 max-h-[min(18rem,calc(100cqh-12rem))] md:inset-x-4 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
          data-testid="slash-menu"
        >
          {matches.map((c, i) => (
            <li
              key={c.name}
              id={`slash-${c.name}`}
              role="option"
              aria-selected={i === activeIdx}
              onMouseDown={(e) => {
                e.preventDefault()
                pick(c)
              }}
              ref={i === activeIdx ? showActive : undefined}
              onMouseMove={() => i !== activeIdx && setActive(i)}
              className={cn('flex cursor-default items-baseline gap-2 rounded-md px-2 py-1.5 text-sm', i === activeIdx && 'bg-accent text-accent-foreground')}
            >
              <span className="max-w-[80%] shrink-0 truncate font-mono">/{c.name}</span>
              {c.argumentHint && <span className="hidden max-w-64 truncate font-mono text-xs text-muted-foreground sm:inline">{c.argumentHint}</span>}
              {c.skill && <span className="rounded bg-claude/15 px-1 text-[10px] uppercase tracking-wide text-claude">skill</span>}
              <span className="ml-auto min-w-0 truncate pl-4 text-xs text-muted-foreground">{c.description}</span>
            </li>
          ))}
        </ul>
      )}
      {suggestion && !text && !running && !small && (
        <div className="pb-2">
          <button
            type="button"
            onClick={() => {
              setText(suggestion)
              box.current?.focus()
            }}
            className="enter-fade inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:border-claude/50 hover:text-foreground max-md:h-11 max-md:px-4 max-md:text-sm"
            data-testid="suggestion"
          >
            <CornerDownRight className="size-3 shrink-0" />
            <span className="truncate">{suggestion}</span>
            <kbd className="ml-1 rounded border px-1 font-mono text-[10px] max-md:hidden">Tab</kbd>
          </button>
        </div>
      )}
      <form
        className={cn('rounded-2xl border border-foreground/10 bg-surface-2 transition-colors duration-150 focus-within:border-foreground/25 dark:bg-foreground/[0.09]', (small || slim) && 'flex items-center', small && 'rounded-xl', slim && 'rounded-3xl')}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            attachments.add(e.target.files ?? [])
            e.target.value = ''
          }}
        />
        {!small && <AttachmentList attachments={attachments} />}
        <textarea
          ref={box}
          value={text}
          onFocus={() => {
            window.clearTimeout(leaving.current)
            setWriting(true)
          }}
          onBlur={() => (leaving.current = window.setTimeout(() => setWriting(false), 250))}
          onChange={(e) => {
            setText(e.target.value)
            setMenuDismissed(false)
            setActive(null)
            setRecalled(null)
          }}
          onPaste={(e) => {
            // text copied from an office program also comes with a picture of itself
            if (e.clipboardData.files.length === 0 || e.clipboardData.types.includes('text/plain')) return
            e.preventDefault()
            attachments.add(e.clipboardData.files)
          }}
          onKeyDown={(e) => {
            if (menuOpen) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                const d = e.key === 'ArrowDown' ? 1 : -1
                setActive((activeIdx + d + matches.length) % matches.length)
                return
              }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && (active !== null || !sendsAsTyped(matches, slash[1])))) {
                e.preventDefault()
                pick(matches[activeIdx])
                return
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                setMenuDismissed(true)
                return
              }
            }
            if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing && walk(e.key, e.currentTarget)) {
              e.preventDefault()
              return
            }
            if (e.key === 'Tab' && !text && suggestion && !running) {
              e.preventDefault()
              setText(suggestion)
              return
            }
            // the keyboard of a phone has no Shift+Return: there, Return is a new line, and the button sends
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (!touch || e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              submit()
            }
          }}
          placeholder={blocked ?? placeholder ?? (running ? (slim ? `${name} is working` : `${name} is working. Messages wait.`) : commands.length && !slim ? `Message ${name}, or type / for commands` : `Message ${name}`)}
          aria-label={`Message ${name}`}
          aria-controls={menuOpen ? 'slash-menu' : undefined}
          aria-activedescendant={menuOpen ? `slash-${matches[activeIdx].name}` : undefined}
          aria-autocomplete="list"
          autoFocus={first}
          rows={1}
          className={cn(
            'field-sizing-content block w-full resize-none bg-transparent px-4 text-base outline-none placeholder:text-muted-foreground md:text-[15px]',
            command && 'font-mono md:text-sm',
            small ? 'h-10 cursor-pointer overflow-hidden py-2 whitespace-nowrap' : slim ? 'h-12 min-w-0 flex-1 overflow-hidden px-1 py-3 whitespace-nowrap' : 'max-h-[min(13rem,40cqh)] min-h-11 pt-3 pb-1 md:min-h-14',
          )}
        />
        <div className={cn('flex items-center gap-1', small ? 'shrink-0 pr-1' : slim ? 'contents' : 'px-2 pb-2 max-md:px-0.5 max-md:pb-0.5')}>
          {small && items.length > 0 && (
            <span className="flex items-center gap-1 px-1 text-xs text-muted-foreground" title={items.map((a) => a.name).join(', ')}>
              <Paperclip className="size-3.5" aria-label="Attached" />
              {items.length}
            </span>
          )}
          <Button type="button" variant="ghost" size="icon" className={cn('rounded-lg max-md:size-11 max-md:rounded-full', small && 'hidden', slim && '-order-1')} onClick={() => fileInput.current?.click()} aria-label="Attach files" title="Attach files">
            <Plus className="size-5" />
          </Button>
          {command && !small && !slim && <ShellHint name={name} host={host} />}
          <span className="ml-auto flex shrink-0 items-center gap-1.5 max-md:gap-0.5">
            {running && (
              <Button type="button" variant="ghost" size="icon" className="rounded-lg max-md:size-11 max-md:rounded-full" onClick={onStop} aria-label="Stop" title="Stop">
                <Square className="size-3.5 fill-current" />
              </Button>
            )}
            <Button type="submit" variant="ghost" size="icon" disabled={empty || Boolean(blocked)} className={cn('rounded-lg max-md:size-11 max-md:rounded-full', !empty && accent, small && 'hidden')} aria-label={command ? 'Run' : 'Send'} title={command ? 'Run' : 'Send'}>
              <ArrowUp className="size-5" />
            </Button>
          </span>
        </div>
      </form>
      {bar && !small && <SessionBar>{bar}</SessionBar>}
    </div>
  )
}
