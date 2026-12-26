import type { CodexHost } from './host.ts'
import { portsOf } from './processes.ts'
import type { ListedThread } from './types.ts'

/** the server every Codex window has for the threads on its screen */
const OWN_SERVER = 'codex_tui'
const FRESH_MS = 5000
const HURRY_MS = 1000

/** Which thread is on the screen of which Codex window: the service says where the window of a thread listens. */
export class CodexScreens {
  private readonly host: CodexHost
  private readonly ports: (pid: number) => number[]
  private readonly now: () => number
  /** `since`: since when it has been there */
  private readonly at = new Map<string, { port: number; since: number }>()
  /** those that never have a window: subagents, and titles being made */
  private readonly others = new Set<string>()
  private lookedAt = 0
  /** a window was seen, or one whose thread isn't known */
  private seen: 'none' | 'known' | 'unknown' = 'unknown'

  constructor(host: CodexHost, ports: (pid: number) => number[] = portsOf, now: () => number = Date.now) {
    this.host = host
    this.ports = ports
    this.now = now
  }

  async refresh(force = false): Promise<void> {
    const old = this.now() - this.lookedAt
    if (!force && (this.seen === 'none' ? old < FRESH_MS * 2 : old < (this.seen === 'unknown' ? HURRY_MS : FRESH_MS))) return
    this.lookedAt = this.now()
    this.seen = 'none'
    const { data: loaded } = await this.host.request<{ data: string[] }>('thread/loaded/list', {})
    for (const id of [...this.at.keys()]) if (!loaded.includes(id)) this.at.delete(id)
    for (const id of [...this.others]) if (!loaded.includes(id)) this.others.delete(id)
    await Promise.all(loaded.filter((id) => !this.others.has(id)).map((id) => this.ask(id).catch(() => undefined)))
  }

  private async ask(threadId: string): Promise<void> {
    const known = this.at.get(threadId)
    if (!known) {
      const { thread } = await this.host.request<{ thread: ListedThread }>('thread/read', { threadId, includeTurns: false })
      if (thread.ephemeral || thread.parentThreadId) return void this.others.add(threadId)
    }
    const { data } = await this.host.request<{ data: { name: string; httpOrigin?: string | null }[] }>('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly' })
    const origin = data.find((s) => s.name === OWN_SERVER)?.httpOrigin
    const port = Number(/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)$/.exec(origin ?? '')?.[1] ?? 0)
    if (!port) this.at.delete(threadId)
    else if (known?.port !== port) this.at.set(threadId, { port, since: this.now() })
  }

  /** The thread on the screen of the Codex in a window whose shell is `pid`; the last one that came there. */
  on(pid: number): string | undefined {
    const ports = this.ports(pid)
    if (ports.length === 0) return undefined
    const [last] = [...this.at].filter(([, a]) => ports.includes(a.port)).sort(([x, a], [y, b]) => b.since - a.since || (x < y ? 1 : -1))
    if (this.seen !== 'unknown') this.seen = last ? 'known' : 'unknown'
    return last?.[0]
  }
}
