/** What the page with the conversations shows, for what isn't part of that page. */
export interface OnScreen {
  page: string
  /** a narrow window shows only one of those that are open */
  seen: string[]
  open: string[]
  /** goes on with one that is open */
  look: (id: string) => void
}

let now: OnScreen | null = null

export const onScreen = (): OnScreen | null => now

/** Returns how to take it back. */
export function show(what: OnScreen): () => void {
  now = what
  return () => {
    if (now === what) now = null
  }
}
