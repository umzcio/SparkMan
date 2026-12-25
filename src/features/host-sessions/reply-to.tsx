import { Reply } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { withMarks } from '@/host-sessions/quotes'
import { useChatBox } from './chat-scroll'
import { useMessageBox } from './message-box'

/** px: how large the button is, and how far from the text; the handles of a selection hang down where fingers make it */
const [WIDTH, HEIGHT, GAP, TOUCH_GAP] = [84, 32, 6, 28]
/** the selection rests this long before the button comes; with a finger it changes all the time */
const REST_MS = 200
/** a tap takes the selection away before it counts as a click */
const TAP_MS = 350

interface Place {
  text: string
  left: number
  top: number
}

/** What is selected, with the numbers of lists and the borders of tables, which browsers leave out. */
function textOf(selection: Selection, range: Range, inside: HTMLElement): string {
  const within = (e: Element) => range.intersectsNode(e)
  const text = selection.toString()
  const entries = [...inside.querySelectorAll('li')].filter(within).map((li) => {
    const list = li.parentElement
    const number = list instanceof HTMLOListElement ? list.start + [...list.children].indexOf(li) : null
    let deep = ''
    for (let up = list?.closest('li'); up; up = up.parentElement?.closest('li')) deep += '  '
    return { mark: `${deep}${number === null ? '-' : `${number}.`} `, line: li.innerText.trimStart().split('\n')[0] }
  })
  return withMarks([...inside.querySelectorAll('table')].some(within) ? text.replace(/\t/g, ' | ') : text, entries)
}

/** Where the selection ends that somebody just made, on the screen. */
function endOf(selection: Selection, range: Range, pointer: { x: number; y: number } | null): { x: number; top: number; bottom: number; up: boolean } {
  const up = range.startContainer === selection.focusNode && range.startOffset === selection.focusOffset
  const caret = document.createRange()
  caret.setStart(selection.focusNode!, selection.focusOffset)
  const at = caret.getClientRects()[0]
  // three clicks select up to the start of the next paragraph, which isn't where anybody looks
  if (at?.height && (!pointer || Math.abs(at.top + at.height / 2 - pointer.y) < 40)) return { x: at.left, top: at.top, bottom: at.bottom, up }
  if (pointer) return { x: pointer.x, top: pointer.y - 10, bottom: pointer.y + 10, up }
  const all = range.getBoundingClientRect()
  return { x: up ? all.left : all.right, top: all.top, bottom: all.bottom, up }
}

/** Around a chat with a message box: what somebody selects in it can go into their next message as a quote. */
export function ReplyTo({ children }: { children: ReactNode }) {
  const { box } = useMessageBox()
  const chat = useChatBox()
  const root = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<Place | null>(null)

  useEffect(() => {
    if (!box) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let pressed = false
    /** where a mouse let go; with fingers and keys there is no such place */
    let pointer: { x: number; y: number } | null = null
    let touch = matchMedia('(pointer: coarse)').matches
    const look = () => {
      const selection = document.getSelection()
      const inside = root.current
      if (!inside || !selection || selection.isCollapsed || selection.rangeCount === 0 || !selection.focusNode) return setPlace(null)
      const range = selection.getRangeAt(0)
      if (!selection.toString().trim() || !inside.contains(range.startContainer) || !(inside.contains(range.endContainer) || range.endOffset === 0)) return setPlace(null)
      const end = endOf(selection, range, pointer)
      const [frame, seen] = [inside.getBoundingClientRect(), chat?.current?.getBoundingClientRect() ?? inside.getBoundingClientRect()]
      const below = touch ? TOUCH_GAP : GAP
      const above = end.up ? end.top - GAP - HEIGHT > seen.top : end.bottom + below + HEIGHT > seen.bottom
      setPlace({
        text: textOf(selection, range, inside),
        left: Math.max(0, Math.min(end.x - frame.left - (end.up ? 0 : WIDTH / 2), frame.width - WIDTH)),
        top: (above ? end.top - GAP - HEIGHT : end.bottom + below) - frame.top,
      })
    }
    const soon = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(look, ms)
    }
    const changed = () => {
      if (pressed) return
      const gone = document.getSelection()?.isCollapsed !== false
      soon(gone ? (touch ? TAP_MS : 0) : REST_MS)
    }
    const down = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-reply]')) return
      touch = e.pointerType !== 'mouse'
      pressed = !touch
      pointer = null
      clearTimeout(timer)
      if (!touch) setPlace(null)
    }
    const up = (e: PointerEvent) => {
      if (!pressed) return
      pressed = false
      pointer = { x: e.clientX, y: e.clientY }
      soon(10)
    }
    const key = () => {
      pointer = null
    }
    document.addEventListener('selectionchange', changed)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', up, true)
    document.addEventListener('keydown', key, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', changed)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', up, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [box, chat])

  return (
    <div ref={root} className="relative">
      {children}
      {box && place && (
        <button
          type="button"
          data-reply
          // the selection stays until the click has counted
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setPlace(null)
            document.getSelection()?.removeAllRanges()
            box.quote(place.text)
          }}
          className="enter-pop absolute z-20 flex items-center justify-center gap-1.5 rounded-full border bg-popover text-xs font-medium text-popover-foreground shadow-md transition-colors duration-150 select-none hover:bg-accent"
          style={{ left: place.left, top: place.top, width: WIDTH, height: HEIGHT }}
        >
          <Reply className="size-3.5" />
          Reply
        </button>
      )}
    </div>
  )
}
