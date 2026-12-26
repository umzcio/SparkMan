/** Asked for anew after a while; one that failed is forgotten at once. */
export function kept<T>(get: () => Promise<T>): (maxAge: number) => Promise<T> {
  let last: { at: number; value: Promise<T> } | null = null
  return (maxAge) => {
    if (last && Date.now() - last.at < maxAge) return last.value
    const mine = { at: Date.now(), value: get() }
    last = mine
    mine.value.catch(() => {
      if (last === mine) last = null
    })
    return mine.value
  }
}
