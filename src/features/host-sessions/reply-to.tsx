import { Reply } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useChatBox } from './chat-scroll'
import { useMessageBox } from './message-box'
import { endOf, forMenu, selectedIn, textOf } from './selected'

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

const Context = createContext<((text: string) => void) | null>(null)

/** Puts something said into the next message as a quote; null where there is no message to write. */
export const useReply = () => useContext(Context)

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
    /** a click for a menu, where some browsers select a word: nobody chose that */
    let other = false
    /** where a mouse let go; with fingers and keys there is no such place */
    let pointer: { x: number; y: number } | null = null
    let touch = matchMedia('(pointer: coarse)').matches
    const look = () => {
      const selection = document.getSelection()
      const inside = root.current
      const range = inside && selectedIn(inside)
      if (!range || !selection?.focusNode) return setPlace(null)
      const end = endOf(selection, range, pointer)
      const [frame, seen] = [inside.getBoundingClientRect(), chat?.current?.getBoundingClientRect() ?? inside.getBoundingClientRect()]
      const below = touch ? TOUCH_GAP : GAP
      const above = end.up ? end.top - GAP - HEIGHT > seen.top : end.bottom + below + HEIGHT > seen.bottom
      setPlace({
        text: textOf(selection, range, inside),
        left: Math.max(0, Math.min(end.x - frame.left - (end.up ? 0 : WIDTH / 2), frame.width - WIDTH)),
        // the end of a long paragraph can be further down than the screen
        top: Math.max(seen.top, Math.min(above ? end.top - GAP - HEIGHT : end.bottom + below, seen.bottom - HEIGHT)) - frame.top,
      })
    }
    const soon = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(look, ms)
    }
    const changed = () => {
      if (pressed || other) return
      const gone = document.getSelection()?.isCollapsed !== false
      soon(gone ? (touch ? TAP_MS : 0) : REST_MS)
    }
    const down = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-reply]')) return
      touch = e.pointerType !== 'mouse'
      other = forMenu(e)
      pressed = !touch && !other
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
      other = false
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
      <Context value={box?.quote ?? null}>{children}</Context>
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
