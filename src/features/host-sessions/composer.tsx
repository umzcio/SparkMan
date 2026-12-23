import { CornerDownRight, FileText, Paperclip, SendHorizontal, Square, X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Attachment } from '@/host-sessions/attachments'
import type { SlashCommandInfo } from '@/host-sessions/protocol'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { formatBytes } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useProvider } from './providers'
import type { Attachments } from './use-attachments'

export interface MenuCommand extends SlashCommandInfo {
  skill: boolean
}

/** Filter commands for the text typed after "/" (prefix matches first). */
export function matchCommands(commands: MenuCommand[], query: string): MenuCommand[] {
  const q = query.toLowerCase()
  const names = (c: MenuCommand) => [c.name, ...(c.aliases ?? [])].map((n) => n.toLowerCase())
  const prefix = commands.filter((c) => names(c).some((n) => n.startsWith(q)))
  const rest = commands.filter((c) => !prefix.includes(c) && (names(c).some((n) => n.includes(q)) || c.description.toLowerCase().includes(q)))
  return [...prefix, ...rest].slice(0, 8)
}

export function Composer({
  running, sending, commands, suggestion, attachments, placeholder, blocked, onSend, onStop,
}: {
  running: boolean
  sending: boolean
  commands: MenuCommand[]
  suggestion: string | null
  attachments: Attachments
  /** what the empty box says, instead of how to write to a session here */
  placeholder?: string
  /** why nothing can be sent right now; what is written stays */
  blocked?: string
  /** settles once the host has the message; what was written stays until then */
  onSend: (text: string, attached: Attachment[]) => Promise<unknown>
  onStop: () => void
}) {
  const { name } = useProvider()
  const [text, setText] = useState('')
  const { items } = attachments
  const [active, setActive] = useState(0)
  const [menuDismissed, setMenuDismissed] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const slash = /^\/(\S*)$/.exec(text)
  const matches = slash ? matchCommands(commands, slash[1]) : []
  const menuOpen = !!slash && !menuDismissed && matches.length > 0
  const activeIdx = Math.min(active, Math.max(0, matches.length - 1))

  const submit = () => {
    const t = text.trim()
    if ((!t && items.length === 0) || sending || blocked) return
    onSend(t, items).then(
      () => {
        // unless something else was typed in the meantime
        setText((now) => (now.trim() === t ? '' : now))
        for (const i of items) attachments.remove(i.id)
      },
      // the reason is on screen already; the message is still here to send again
      () => undefined,
    )
  }

  const pick = (c: MenuCommand) => {
    setText(`/${c.name} `)
    setMenuDismissed(true)
    box.current?.focus()
  }

  return (
    <div className="relative border-t">
      {menuOpen && (
        <ul
          role="listbox"
          id="slash-menu"
          aria-label="Commands"
          className="absolute inset-x-3 bottom-full mb-1 max-h-72 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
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
              onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-default items-baseline gap-2 rounded-md px-2 py-1.5 text-sm', i === activeIdx && 'bg-accent text-accent-foreground')}
            >
              <span className="font-mono">/{c.name}</span>
              {c.argumentHint && <span className="font-mono text-xs text-muted-foreground">{c.argumentHint}</span>}
              {c.skill && <span className="rounded bg-claude/15 px-1 text-[10px] uppercase tracking-wide text-claude">skill</span>}
              <span className="ml-auto truncate pl-4 text-xs text-muted-foreground">{c.description}</span>
            </li>
          ))}
        </ul>
      )}
      {suggestion && !text && !running && (
        <div className="px-3 pt-2">
          <button
            type="button"
            onClick={() => {
              setText(suggestion)
              box.current?.focus()
            }}
            className="enter-fade inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:border-claude/50 hover:text-foreground"
            data-testid="suggestion"
          >
            <CornerDownRight className="size-3 shrink-0" />
            <span className="truncate">{suggestion}</span>
            <kbd className="ml-1 rounded border px-1 font-mono text-[10px]">Tab</kbd>
          </button>
        </div>
      )}
      {items.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-2" data-testid="attachments">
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
      )}
      <form
        className="flex items-end gap-2 p-3"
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
        <Button type="button" variant="ghost" size="icon" onClick={() => fileInput.current?.click()} aria-label="Attach files">
          <Paperclip />
        </Button>
        <Textarea
          ref={box}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setMenuDismissed(false)
            setActive(0)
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
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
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
            if (e.key === 'Tab' && !text && suggestion && !running) {
              e.preventDefault()
              setText(suggestion)
              return
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
          placeholder={blocked ?? placeholder ?? (running ? `${name} is working — messages you send now are queued` : commands.length ? `Message ${name} on this host — / for commands` : `Message ${name} on this host`)}
          aria-label={`Message ${name}`}
          aria-controls={menuOpen ? 'slash-menu' : undefined}
          aria-activedescendant={menuOpen ? `slash-${matches[activeIdx].name}` : undefined}
          aria-autocomplete="list"
          autoFocus
          rows={2}
          className="max-h-48 min-h-11 resize-none"
        />
        {running && (
          <Button type="button" variant="outline" size="icon" onClick={onStop} aria-label="Stop">
            <Square />
          </Button>
        )}
        <Button type="submit" size="icon" disabled={(!text.trim() && items.length === 0) || sending || Boolean(blocked)} aria-label="Send">
          <SendHorizontal />
        </Button>
      </form>
    </div>
  )
}
