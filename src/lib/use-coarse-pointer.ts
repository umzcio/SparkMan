import { useEffect, useSyncExternalStore } from 'react'

/** Some phones call their finger a fine pointer: a small screen that can be touched counts, too. */
export const TOUCH = '(pointer: coarse), (any-pointer: coarse) and (max-device-width: 767px)'

/** True on touch-first screens (phones, tablets): no hover, no Shift-click. */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(TOUCH)
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    },
    () => window.matchMedia(TOUCH).matches,
    () => false,
  )
}

/**
 * A phone brings its keyboard back with the page when somebody returns from another app and had been typing.
 * They come to read: whoever wants to write taps the box.
 */
export function useKeyboardStaysAway(): void {
  useEffect(() => {
    const away = () => {
      const on = document.activeElement
      if (document.hidden && window.matchMedia(TOUCH).matches && (on instanceof HTMLTextAreaElement || on instanceof HTMLInputElement)) on.blur()
    }
    document.addEventListener('visibilitychange', away)
    return () => document.removeEventListener('visibilitychange', away)
  }, [])
}
