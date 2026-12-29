import type { GrokMode } from '../../src/host-sessions/protocol.ts'
import { FollowedWindows } from '../host-sessions/followed-windows.ts'
import { quoted, type AgentWindowsOptions } from '../host-sessions/windows.ts'
import type { GrokRecords } from './records.ts'
import { readGrokScreen } from './screen.ts'
import { GrokWindow, type GrokWindowEvents } from './window.ts'

export interface GrokWindowsOptions extends Pick<AgentWindowsOptions, 'tmux' | 'freshMs' | 'tickMs' | 'upMs' | 'program' | 'end'> {
  records: GrokRecords
  /** what a shell on this host calls it */
  bin?: string
  /** the conversation on the screen of the program below this process */
  on?: (pid: number) => string | null
  /** how often a window is looked at, and how often while something is typed */
  everyMs?: number
  typeMs?: number
}

/** The model and how hard it thinks are the conversation's own: as options, Grok would keep the latter for all new ones. */
const FLAGS: Record<GrokMode, string[]> = {
  default: ['--permission-mode', 'default'],
  ask: ['--permission-mode', 'default'],
  'auto-review': ['--permission-mode', 'auto'],
  plan: ['--permission-mode', 'plan'],
  'always-approve': ['--always-approve'],
}

/**
 * The tmux windows that Grok sessions are open in. Grok lets one program at a time have a conversation, so the one in the
 * window is the only one then: SparkMan reads what it writes down, looks at its screen, and types there.
 */
export class GrokWindows extends FollowedWindows {
  private readonly own: GrokWindowsOptions
  private readonly starts = new Map<string, GrokMode>()
  readonly records: GrokRecords

  constructor(opts: GrokWindowsOptions) {
    const { tmux, freshMs, tickMs, upMs, program, end, records, bin = 'grok' } = opts
    const on = opts.on ?? ((pid: number) => records.on(pid))
    super({
      ...Object.fromEntries(Object.entries({ tmux, freshMs, tickMs, upMs, program, end }).filter(([, v]) => v !== undefined)),
      name: 'Grok',
      tag: 'grok',
      on,
      mark: '@sparkman-grok',
      otherwise: 'grok',
      keyOf: (s) => s.threadId,
      draft: (ansi) => {
        const now = readGrokScreen(ansi)
        return now.kind === 'box' ? now.draft : null
      },
      command: (id) => [quoted(bin), '-r', quoted(id), ...FLAGS[this.starts.get(id) ?? 'default']].join(' '),
      // one without a word in it is nobody's session yet
      found: (pid) => {
        const now = on(pid)
        return now && records.of(now)?.begun ? now : undefined
      },
    })
    this.own = opts
    this.records = records
  }

  prepare(conversation: string, mode: GrokMode): void {
    this.starts.set(conversation, mode)
  }

  /** Takes part in the window of a conversation; null when it has none. */
  join(conversation: string, after: number, on: GrokWindowEvents): GrokWindow | null {
    const at = this.of(conversation)
    if (!at) return null
    const { everyMs, typeMs } = this.own
    return new GrokWindow({ tmux: this.tmux, pane: at.pane, name: `tmux ${at.session}`, record: this.records.record(conversation), after, ...(everyMs ? { everyMs } : {}), ...(typeMs ? { tickMs: typeMs } : {}) }, on)
  }
}
