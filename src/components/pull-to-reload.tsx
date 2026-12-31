import { RotateCw } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'

/** the arrow follows the finger, slower than it */
const FOLLOWS = 0.45
/** let go from here on, and it loads anew */
const FAR = 64
const FARTHEST = 88
/** before that it may just as well be a tap, or a swipe to the side */
const SURE = 10
const ANSWER_MS = 6000

/** On the Home Screen there is no browser around the page, and so nothing to load it anew with. */
const onHomeScreen = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

/** Whether a drag down from here has nothing left to scroll, and isn't meant for something else. */
function atTop(from: EventTarget | null): boolean {
  if (window.scrollY > 0 || document.querySelector('[role=dialog], [role=alertdialog], [role=menu]')) return false
  // somebody who writes there marks text, or moves the cursor
  if (!(from instanceof Element) || from.closest('input, textarea, [contenteditable]')?.contains(document.activeElement)) return false
  for (let el: Element | null = from; el; el = el.parentElement) if (el.scrollTop > 0) return false
  return true
}

/** Drag down from the top to load SparkMan anew, as in any app. */
export function PullToReload() {
  const mark = useRef<HTMLDivElement>(null)
  const arrow = useRef<SVGSVGElement>(null)
  useEffect(() => {
    if (!onHomeScreen()) return
    // the page itself stays where it is
    document.documentElement.classList.add('no-bounce')
    let start: { x: number; y: number } | null = null
    /** how far down the arrow is */
    let far = 0
    let loading = false
    const place = (to: number, moving: boolean) => {
      far = to
      const [m, a] = [mark.current, arrow.current]
      if (!m || !a) return
      m.style.transition = moving ? 'none' : ''
      m.style.transform = `translate(-50%, ${to}px)`
      m.style.opacity = String(Math.min(1, to / (FAR * 0.6)))
      a.style.transform = `rotate(${(to / FAR) * 270}deg)`
      m.toggleAttribute('data-far', to >= FAR)
    }
    const back = () => {
      start = null
      if (far > 0) place(0, false)
    }
    const down = (e: TouchEvent) => {
      const [t] = e.touches
      if (loading) return
      if (e.touches.length > 1) return back()
      start = atTop(e.target) ? { x: t.clientX, y: t.clientY } : null
    }
    const move = (e: TouchEvent) => {
      if (!start || loading) return
      const [x, y] = [e.touches[0].clientX - start.x, e.touches[0].clientY - start.y]
      if (far === 0) {
        // the browser takes a drag over as soon as nobody says no; there is nothing it could scroll
        if (y > Math.abs(x) && e.cancelable) e.preventDefault()
        if (Math.hypot(x, y) < SURE) return
        // to the side, up, or a menu that a long press has opened, or text it has marked
        if (y < Math.abs(x) * 1.5 || !atTop(e.target) || window.getSelection()?.isCollapsed === false) return void (start = null)
      }
      if (e.cancelable) e.preventDefault()
      place(Math.max(0.01, Math.min(FARTHEST, (y - SURE) * FOLLOWS)), true)
    }
    const up = async () => {
      if (loading) return
      if (!start || far < FAR) return back()
      start = null
      loading = true
      place(FAR, false)
      mark.current?.setAttribute('data-loading', '')
      try {
        // without the host there would be an empty page then, and no way back from it
        const res = await fetch('/', { cache: 'no-store', signal: AbortSignal.timeout(ANSWER_MS) })
        if (!res.ok) throw new Error()
        window.location.reload()
      } catch {
        toast.error('SparkMan can’t be reached right now')
        loading = false
        mark.current?.removeAttribute('data-loading')
        place(0, false)
      }
    }
    window.addEventListener('touchstart', down, { passive: true })
    window.addEventListener('touchmove', move, { passive: false })
    window.addEventListener('touchend', up)
    window.addEventListener('touchcancel', back)
    return () => {
      document.documentElement.classList.remove('no-bounce')
      window.removeEventListener('touchstart', down)
      window.removeEventListener('touchmove', move)
      window.removeEventListener('touchend', up)
      window.removeEventListener('touchcancel', back)
    }
  }, [])
  return (
    <div
      ref={mark}
      aria-hidden
      data-testid="pull-to-reload"
      className={cn(
        'group pointer-events-none fixed top-[calc(env(safe-area-inset-top)-2.75rem)] left-1/2 z-50 grid size-10 place-items-center rounded-full border bg-popover text-muted-foreground opacity-0 shadow-lg',
        'transition-[transform,opacity] duration-200 ease-(--ease-out-strong) data-far:border-brand/50 data-far:text-brand',
      )}
    >
      <span className="group-data-loading:animate-spin">
        <RotateCw ref={arrow} className="size-4.5" />
      </span>
    </div>
  )
}
