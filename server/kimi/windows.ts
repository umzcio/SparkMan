import type { Effort, KimiMode } from '../../src/host-sessions/protocol.ts'
import { FollowedWindows } from '../host-sessions/followed-windows.ts'
import { quoted, type AgentWindowsOptions } from '../host-sessions/windows.ts'
import { linesIn } from '../host-sessions/tail.ts'
import { KimiRecords } from './records.ts'
import { readKimiScreen } from './screen.ts'
import { KimiWindow, type KimiWindowEvents, type KimiWindowOptions } from './window.ts'

export interface KimiWindowsOptions extends Pick<AgentWindowsOptions, 'tmux' | 'freshMs' | 'tickMs' | 'upMs' | 'program' | 'end'>, Pick<KimiWindowOptions, 'everyMs'> {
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
export class KimiWindows extends FollowedWindows {
  private readonly own: KimiWindowsOptions
  private readonly starts = new Map<string, KimiStart>()
  readonly records: KimiRecords

  constructor(opts: KimiWindowsOptions) {
    const { tmux, freshMs, tickMs, upMs, program, end, bin = 'kimi', records } = opts
    const on = opts.on ?? ((pid: number) => records.on(pid))
    super({
      ...Object.fromEntries(Object.entries({ tmux, freshMs, tickMs, upMs, program, end }).filter(([, v]) => v !== undefined)),
      name: 'Kimi',
      tag: 'kimi',
      on,
      mark: '@sparkman-kimi',
      otherwise: 'kimi',
      keyOf: (s) => s.threadId,
      draft: (ansi) => {
        const now = readKimiScreen(ansi)
        return now.kind === 'box' ? now.draft : null
      },
      command: (id) => {
        const s = this.starts.get(id)
        // whoever begins a session in a folder here trusts it, on the page as well
        return ['KIMI_CODE_TRUST_WORKSPACE=1', quoted(bin), '-S', quoted(id), ...(s?.model ? ['-m', quoted(s.model)] : []), ...(s && s.mode !== 'manual' ? [`--${s.mode}`] : [])].join(' ')
      },
      // one without a word in it is nobody's session yet
      found: (pid) => {
        const now = on(pid)
        return now && records.of(now)?.begun ? now : undefined
      },
    })
    this.own = opts
    this.records = records
  }

  /** How much of a conversation is written down by now. */
  written(conversation: string): number {
    return linesIn(this.records.log(conversation))
  }

  prepare(conversation: string, start: KimiStart): void {
    this.starts.set(conversation, start)
  }

  /** Takes part in the window of a conversation; null when it has none. */
  join(conversation: string, after: number, on: KimiWindowEvents): KimiWindow | null {
    const at = this.of(conversation)
    if (!at) return null
    const { everyMs, typeMs } = this.own
    return new KimiWindow({ tmux: this.tmux, pane: at.pane, name: `tmux ${at.session}`, log: this.records.log(conversation), after, ...(everyMs ? { everyMs } : {}), ...(typeMs ? { tickMs: typeMs } : {}) }, on)
  }
}
