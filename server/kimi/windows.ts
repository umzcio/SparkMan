import type { Effort, KimiMode } from '../../src/host-sessions/protocol.ts'
import { AgentWindows, quoted, type AgentWindowsOptions } from '../host-sessions/windows.ts'
import { linesIn } from '../host-sessions/tail.ts'
import { KimiRecords } from './records.ts'
import { KimiWindow, type KimiWindowEvents, type KimiWindowOptions } from './window.ts'

export interface KimiWindowsOptions extends Pick<AgentWindowsOptions, 'tmux' | 'freshMs' | 'tickMs' | 'upMs'>, Pick<KimiWindowOptions, 'everyMs'> {
  records: KimiRecords
  /** what a shell on this host calls it */
  bin?: string
  /** the conversation on the screen of the program below this process */
  on?: (pid: number) => string | null
  /** how often a window is looked at while something is typed */
  typeMs?: number
}

/** How it is started in a window. */
export interface KimiStart {
  model: string | null
  effort?: Effort
  mode: KimiMode
}

/**
 * The tmux windows that Kimi sessions are open in. Kimi's server doesn't hear what a window does, and a window doesn't
 * hear the server: the one in the window is the only one then. SparkMan reads what it writes down, looks at its screen,
 * and types there.
 */
export class KimiWindows extends AgentWindows {
  private readonly own: KimiWindowsOptions
  private readonly starts = new Map<string, KimiStart>()
  private readonly on: (pid: number) => string | null
  /** where each was seen last */
  private readonly was = new Map<string, string>()
  readonly records: KimiRecords
  /** a conversation is open in a window */
  follow: (conversation: string) => Promise<void> = async () => undefined
  /** the list of windows is up to date */
  looked: () => void = () => undefined
  /** the conversations that had one when SparkMan went away */
  before: () => string[] = () => []

  constructor(opts: KimiWindowsOptions) {
    const { tmux, freshMs, tickMs, upMs, bin = 'kimi', records } = opts
    const on = opts.on ?? ((pid: number) => records.on(pid))
    super({
      ...Object.fromEntries(Object.entries({ tmux, freshMs, tickMs, upMs }).filter(([, v]) => v !== undefined)),
      name: 'Kimi',
      mark: '@sparkman-kimi',
      otherwise: 'kimi',
      keyOf: (s) => s.threadId,
      command: (id) => {
        const s = this.starts.get(id)
        // whoever begins a session in a folder here trusts it, on the page as well
        return ['KIMI_CODE_TRUST_WORKSPACE=1', quoted(bin), '-S', quoted(id), ...(s?.model ? ['-m', quoted(s.model)] : []), ...(s && s.mode !== 'manual' ? [`--${s.mode}`] : [])].join(' ')
      },
      up: (id, pid) => on(pid) === id,
      // one without a word in it is nobody's session yet
      found: (pid) => {
        const now = on(pid)
        return now && records.of(now)?.begun ? now : undefined
      },
      opened: (id) => this.follow(id),
    })
    this.own = opts
    this.on = on
    this.records = records
  }

  /** How much of a conversation is written down by now. */
  written(conversation: string): number {
    return linesIn(this.records.log(conversation))
  }

  prepare(conversation: string, start: KimiStart): void {
    this.starts.set(conversation, start)
  }

  override async look(force = false): Promise<void> {
    await super.look(force)
    for (const id of this.keys()) this.was.set(id, this.of(id)!.pane)
  }

  /** Whether the window it was in has another conversation on its screen by now: after /new or /resume there. */
  async others(conversation: string): Promise<boolean> {
    const pane = this.of(conversation)?.pane ?? this.was.get(conversation)
    const pid = pane ? Number(await this.tmux(['display-message', '-p', '-t', pane, '#{pane_pid}']).catch(() => '')) : 0
    const now = pid > 0 ? this.on(pid) : null
    return now !== null && now !== conversation
  }

  /** Takes part in the window of a conversation; null when it has none. */
  join(conversation: string, after: number, on: KimiWindowEvents): KimiWindow | null {
    const at = this.of(conversation)
    if (!at) return null
    const { everyMs, typeMs } = this.own
    return new KimiWindow({ tmux: this.tmux, pane: at.pane, name: `tmux ${at.session}`, log: this.records.log(conversation), after, ...(everyMs ? { everyMs } : {}), ...(typeMs ? { tickMs: typeMs } : {}) }, on)
  }

  /** Follows the windows that are there, now and from now on. */
  watch(everyMs = 2000): () => void {
    let first = true
    const look = async () => {
      await this.look()
      // those whose window is gone, or has something else on its screen: they have a last look, too
      const gone = [...(first ? this.before() : []), ...[...this.was.keys()].filter((id) => !this.of(id))]
      first = false
      for (const id of new Set([...this.keys(), ...gone])) await this.follow(id).catch((err: unknown) => console.warn(`[kimi] a window couldn’t be followed: ${err instanceof Error ? err.message : String(err)}`))
      for (const id of gone) if (!this.of(id)) this.was.delete(id)
      this.looked()
    }
    void look()
    const timer = setInterval(() => void look(), everyMs)
    timer.unref()
    return () => clearInterval(timer)
  }
}
