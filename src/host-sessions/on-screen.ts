/** What the page with the conversations shows, for what isn't part of that page. */
export interface OnScreen {
  page: string
  /** those that somebody can see: a small window doesn't show all that are open */
  seen: string[]
  /** goes on with one, in the place of the one used last unless it is open already */
  go: (id: string) => void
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
