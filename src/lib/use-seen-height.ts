import { useEffect } from 'react'

/** So much less than the window, and it is a keyboard, not the browser's own bars. */
const KEYBOARD = 120

/**
 * An iPhone puts its keyboard over the page and moves the page up, and with it whatever stands at its top. While that is so,
 * `--seen-height` and `--seen-top` on the page say which part of it is in view; otherwise they aren't there.
 */
export function useSeenHeight(on: boolean) {
  useEffect(() => {
    const seen = window.visualViewport
    if (!on || !seen) return
    const { style } = document.documentElement
    const clear = () => {
      style.removeProperty('--seen-height')
      style.removeProperty('--seen-top')
    }
    const look = () => {
      // zoomed in with two fingers it is smaller, too
      if (seen.scale > 1.01 || window.innerHeight - seen.height < KEYBOARD) return clear()
      style.setProperty('--seen-height', `${Math.round(seen.height)}px`)
      style.setProperty('--seen-top', `${Math.round(seen.offsetTop)}px`)
    }
    look()
    seen.addEventListener('resize', look)
    seen.addEventListener('scroll', look)
    return () => {
      seen.removeEventListener('resize', look)
      seen.removeEventListener('scroll', look)
      clear()
    }
  }, [on])
}
