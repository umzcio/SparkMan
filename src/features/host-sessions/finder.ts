/** so long names are gathered before the host is asked about them */
const GATHER_MS = 30
const AT_ONCE = 100
/** a file can come later than its name: it is looked for again when it is named again, but not all the time */
const AGAIN_MS = 2000

/** Knows which names in a conversation are files on the host. */
export class Finder {
  private readonly known = new Map<string, { path?: string; at: number }>()
  private readonly wanted = new Set<string>()
  private readonly later = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private readonly ask: (names: string[]) => Promise<Record<string, string>>

  constructor(ask: (names: string[]) => Promise<Record<string, string>>) {
    this.ask = ask
  }

  readonly subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  path(name: string): string | undefined {
    return this.known.get(name)?.path
  }

  look(name: string): void {
    const known = this.known.get(name)
    if (known?.path || this.wanted.has(name)) return
    const wait = known ? known.at + AGAIN_MS - Date.now() : 0
    if (wait > 0) {
      if (this.later.has(name)) return
      this.later.add(name)
      setTimeout(() => {
        this.later.delete(name)
        this.look(name)
      }, wait)
      return
    }
    if (this.wanted.size === 0) setTimeout(() => void this.send(), GATHER_MS)
    this.wanted.add(name)
  }

  private async send(): Promise<void> {
    const names = [...this.wanted]
    this.wanted.clear()
    for (let i = 0; i < names.length; i += AT_ONCE) {
      const some = names.slice(i, i + AT_ONCE)
      // without an answer they stay what they were: words
      const found = await this.ask(some).catch(() => null)
      if (!found) return
      for (const name of some) this.known.set(name, { path: found[name], at: Date.now() })
      for (const fn of this.listeners) fn()
    }
  }
}
