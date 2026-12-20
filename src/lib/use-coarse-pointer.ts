import { useSyncExternalStore } from 'react'

const QUERY = '(pointer: coarse)'

/** True on touch-first screens (phones, tablets): no hover, no Shift-click. */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(QUERY)
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    },
    () => window.matchMedia(QUERY).matches,
    () => false,
  )
}
