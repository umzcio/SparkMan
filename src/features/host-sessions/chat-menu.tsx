import { BookmarkPlus, Copy, Download, FileText, Link2, Reply } from 'lucide-react'
import { useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { MAX_PROMPT_TEXT } from '@/host-sessions/protocol'
import { beginning } from '@/host-sessions/quotes'
import type { TranscriptItem } from '@/host-sessions/reduce-events'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { plainHtml, toClipboard, type Copied } from './copying'
import { NewPrompt, usePrompts } from './prompts'
import { useReply } from './reply-to'
import { forMenu, isOn, selectedIn, textOf } from './selected'

/** What was clicked on. */
type Target =
  | { on: 'selection'; text: string; range: Range }
  /** `path` is empty for one that came with a message: it has no place of its own */
  | { on: 'file'; link: HTMLAnchorElement; path: string }
  | { on: 'message'; text: string; said: HTMLElement | null }

/** The browser knows more to do with these. */
const ITS_OWN = 'a[href], img, video, button'

const copy = (what: Copied) => void toClipboard(what).catch(() => toast.error('Clipboard unavailable in this browser'))

/** The same as with the keyboard: programs that show more than text get its looks, too. */
function copySelected({ text, range }: Extract<Target, { on: 'selection' }>) {
  const selection = document.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  if (!document.execCommand('copy')) copy({ text })
}

function download(link: HTMLAnchorElement) {
  const url = new URL(link.href)
  url.searchParams.set('download', '1')
  const a = document.createElement('a')
  a.href = url.href
  a.download = ''
  a.click()
}

/** A conversation where a right click offers what can be done with a message, a file, or what is selected. Everywhere else in it, with Shift, and on phones it is the browser's own. */
export function ChatMenu({ items, children, ...rest }: { items: TranscriptItem[]; children: ReactNode; className?: string; 'data-testid'?: string }) {
  const root = useRef<HTMLDivElement>(null)
  const reply = useReply()
  const { data: prompts } = usePrompts()
  const [menu, setMenu] = useState<{ n: number; x: number; y: number; target: Target } | null>(null)
  const [open, setOpen] = useState(false)
  const [prompt, setPrompt] = useState<string | null>(null)
  /** how it was when the button went down: on a Mac, the browser selects the word there before it says that somebody clicked */
  const before = useRef<{ touch: boolean; selected: Range | null } | null>(null)

  const onPointerDown = (e: PointerEvent) => {
    before.current = forMenu(e) || e.pointerType !== 'mouse' ? { touch: e.pointerType !== 'mouse', selected: root.current && selectedIn(root.current) } : null
  }

  const targetOf = (e: MouseEvent, selected: Range | null): Target | null => {
    const at = e.target as Element
    if (at.closest('input, textarea')) return null
    if (selected) return { on: 'selection', text: textOf(document.getSelection()!, selected, root.current!), range: selected }
    const link = at.closest<HTMLAnchorElement>('a[data-file]')
    if (link) return { on: 'file', link, path: link.dataset.file ?? '' }
    const message = at.closest(ITS_OWN) ? null : at.closest<HTMLElement>('[data-message]')
    const item = message && items.find((i) => i.key === message.dataset.message)
    if (!item || (item.type !== 'user' && item.type !== 'assistant') || !item.text) return null
    return { on: 'message', text: item.text, said: message.querySelector<HTMLElement>('[data-said]') }
  }

  const onContextMenu = (e: MouseEvent) => {
    const was = before.current
    before.current = null
    if (e.shiftKey || was?.touch || !root.current) return
    // without a click it came from the keyboard, and is about whatever is selected
    const meant = was ? was.selected !== null && isOn(was.selected, e.clientX, e.clientY) : true
    const target = targetOf(e, meant ? selectedIn(root.current) : null)
    if (!target) return
    e.preventDefault()
    if (target.on !== 'selection') document.getSelection()?.removeAllRanges()
    setMenu((now) => ({ n: (now?.n ?? 0) + 1, x: e.clientX, y: e.clientY, target }))
    setOpen(true)
  }

  const target = menu?.target
  return (
    <>
      <div ref={root} onPointerDownCapture={onPointerDown} onContextMenu={onContextMenu} {...rest}>
        {children}
      </div>
      {menu && target && (
        <DropdownMenu key={menu.n} open={open} onOpenChange={setOpen} modal={false}>
          {/* outside: what moves in would take it along */}
          {createPortal(
            <DropdownMenuTrigger asChild>
              <span aria-hidden className="pointer-events-none fixed" style={{ left: menu.x, top: menu.y }} />
            </DropdownMenuTrigger>,
            document.body,
          )}
          <DropdownMenuContent
            side="right"
            // not under the pointer: letting go there would already pick something
            sideOffset={2}
            collisionPadding={8}
            className="w-auto min-w-40"
            aria-labelledby={undefined}
            aria-label={target.on === 'file' ? 'File' : target.on === 'message' ? 'Message' : 'Selected text'}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onContextMenu={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
          >
            {target.on === 'file' ? (
              <>
                <DropdownMenuItem onSelect={() => target.link.click()}>
                  <FileText />
                  Open
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => download(target.link)}>
                  <Download />
                  Download
                </DropdownMenuItem>
                {target.path && (
                  <DropdownMenuItem onSelect={() => copy({ text: target.path })}>
                    <Link2 />
                    Copy path
                  </DropdownMenuItem>
                )}
              </>
            ) : (
              <>
                {reply && (
                  <DropdownMenuItem
                    onSelect={() => {
                      document.getSelection()?.removeAllRanges()
                      reply(target.on === 'message' ? beginning(target.text) : target.text)
                    }}
                  >
                    <Reply />
                    Reply
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => (target.on === 'selection' ? copySelected(target) : copy({ text: target.text, html: target.said ? plainHtml(target.said) : undefined }))}>
                  <Copy />
                  {target.on === 'selection' ? 'Copy' : 'Copy message'}
                </DropdownMenuItem>
                {target.on === 'message' && prompts && (
                  <DropdownMenuItem disabled={target.text.length > MAX_PROMPT_TEXT} onSelect={() => setPrompt(target.text)}>
                    <BookmarkPlus />
                    Save as prompt
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {prompt !== null && <NewPrompt text={prompt} onClose={() => setPrompt(null)} />}
    </>
  )
}
