import { ArrowDown } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'

/** this close to the end still counts as being there */
const NEAR = 48
const FIRST = 60
const MORE = 100
/** things in the chat open and close this fast, in ms */
const OPENING = 260
/** how far above the screen earlier messages are drawn, so that reading back doesn't stop */
const AHEAD = 1200
/** what is drawn before the message somebody goes back to, and the room above it on the screen, in px */
const BEFORE = 5
const ROOM = 12

const ScrollBox = createContext<{ box: RefObject<HTMLDivElement | null>; atEnd: RefObject<boolean>; hold: () => void; leave: () => void } | null>(null)
const nothing = () => {}

/** Call it when the reader opens something in the chat: it then grows downward, instead of away from under the pointer. */
export const useHold = (): (() => void) => useContext(ScrollBox)?.hold ?? nothing

/** The element a chat scrolls in. */
export const useChatBox = (): RefObject<HTMLDivElement | null> | undefined => useContext(ScrollBox)?.box

/** The part of a chat that scrolls: it stays at the end for as long as the reader does, and otherwise stays where they are. */
export function ChatScroll({ latest, sent = 0, children }: { /** changes with everything new at the end */ latest: string; /** changes when the reader sends something: that brings them back to the end */ sent?: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const last = useRef(0)
  const height = useRef(0)
  /** what the end looked like when they left it */
  const [left, setLeft] = useState<string | null>(null)
  const now = useRef(latest)
  useEffect(() => {
    now.current = latest
  }, [latest])

  const toEnd = useCallback(() => {
    atEnd.current = true
    setLeft(null)
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [])

  useLayoutEffect(() => {
    const [outer, inner] = [box.current, content.current]
    if (!outer || !inner) return
    const stay = () => {
      height.current = outer.clientHeight
      if (atEnd.current) outer.scrollTop = outer.scrollHeight
    }
    stay()
    const sizes = new ResizeObserver(stay)
    sizes.observe(outer)
    sizes.observe(inner)
    return () => sizes.disconnect()
  }, [])

  useEffect(() => {
    if (sent > 0) toEnd()
  }, [sent, toEnd])

  const onScroll = () => {
    const el = box.current
    // the browser moves it, too, when the message box below grows or shrinks: that isn't the reader
    if (!el || el.clientHeight === 0 || el.clientHeight !== height.current) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR
    // more text below isn't leaving: only going up is
    if (near) {
      atEnd.current = true
      setLeft(null)
    } else if (el.scrollTop < last.current - 1) {
      atEnd.current = false
      setLeft((was) => was ?? now.current)
    }
    last.current = el.scrollTop
  }

  const hold = useCallback(() => {
    if (!atEnd.current) return
    atEnd.current = false
    setTimeout(() => {
      const el = box.current
      if (!el || atEnd.current) return
      atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR
      if (!atEnd.current) setLeft((was) => was ?? now.current)
    }, OPENING)
  }, [])

  const leave = useCallback(() => {
    atEnd.current = false
    setLeft((was) => was ?? now.current)
  }, [])

  const value = useMemo(() => ({ box, atEnd, hold, leave }), [hold, leave])
  return (
    <div className="relative min-h-0 flex-1">
      <div ref={box} onScroll={onScroll} className="h-full overflow-y-auto overscroll-contain px-4 py-4 [overflow-anchor:none]" data-testid="chat-scroll">
        <div ref={content} className="min-h-full">
          <ScrollBox.Provider value={value}>{children}</ScrollBox.Provider>
        </div>
      </div>
      {left !== null && (
        <button
          type="button"
          onClick={toEnd}
          className="enter-pop absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md transition-colors duration-150 hover:bg-accent max-md:h-11 max-md:px-4 max-md:text-sm"
          data-testid="to-latest"
        >
          <ArrowDown className="size-3.5" />
          {left === latest ? 'Latest' : 'New messages'}
        </button>
      )}
    </div>
  )
}

/**
 * Which part of a long chat is drawn: the end, and what comes before it as the reader gets there. `mine` is the place of
 * the last message they sent, -1 without one: `mark` goes in front of it, `above` says that it is further up than the
 * screen shows, and `toMine` leads there.
 */
export function useWindow(length: number, mine = -1): { from: number; top: RefObject<HTMLDivElement | null>; mark: RefObject<HTMLDivElement | null>; above: boolean; toMine: () => void } {
  const scroll = useContext(ScrollBox)
  const top = useRef<HTMLDivElement>(null)
  const [start, setStart] = useState(() => Math.max(0, length - FIRST))
  // a conversation that was read again can be shorter
  const from = Math.min(start, Math.max(0, length - FIRST))
  const below = useRef<number | null>(null)

  useLayoutEffect(() => {
    const el = scroll?.box.current
    if (el && below.current !== null) el.scrollTop = el.scrollHeight - below.current
    below.current = null
  }, [from, scroll])

  useEffect(() => {
    const el = scroll?.box.current
    if (!el || !top.current || from === 0) return
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        below.current = el.scrollHeight - el.scrollTop
        setStart(Math.max(0, from - MORE))
      },
      { root: el, rootMargin: `${AHEAD}px 0px 0px 0px` },
    )
    seen.observe(top.current)
    return () => seen.disconnect()
  }, [from, scroll])

  // left open for hours, it would grow without an end
  useEffect(() => {
    if (scroll?.atEnd.current && length - from > FIRST + 2 * MORE) setStart(length - FIRST)
  }, [length, from, scroll])

  const mark = useRef<HTMLDivElement>(null)
  const drawn = mine >= from
  const [passed, setPassed] = useState(false)
  useEffect(() => {
    const el = scroll?.box.current
    if (!el || !mark.current || mine < 0 || !drawn) return
    // everything below the screen counts as in it: only what is above is out
    const seen = new IntersectionObserver((entries) => setPassed(!entries.at(-1)!.isIntersecting), { root: el, rootMargin: '0px 0px 10000000px 0px' })
    seen.observe(mark.current)
    return () => seen.disconnect()
  }, [mine, drawn, scroll])

  const [jumps, setJumps] = useState(0)
  useLayoutEffect(() => {
    const el = scroll?.box.current
    if (jumps > 0 && el && mark.current) el.scrollTop += mark.current.getBoundingClientRect().top - el.getBoundingClientRect().top - ROOM
  }, [jumps, scroll])
  const toMine = () => {
    scroll?.leave()
    setStart((now) => Math.max(0, Math.min(now, mine - BEFORE)))
    setJumps((n) => n + 1)
  }

  return { from, top, mark, above: mine >= 0 && (!drawn || passed), toMine }
}
