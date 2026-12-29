import { AgentWindows, quoted, type AgentWindowsOptions } from '../host-sessions/windows.ts'
import type { CodexScreens } from './screens.ts'

export interface CodexWindowsOptions extends Pick<AgentWindowsOptions, 'tmux' | 'freshMs' | 'tickMs' | 'upMs' | 'stayMs' | 'program' | 'end'> {
  /** where the service listens that both sides talk to */
  socket: string
  /** what is on the screens of the windows */
  screens?: CodexScreens
  /** what a shell on this host calls Codex */
  bin?: string
}

/** What stands behind the last `›`; what Codex puts there itself is printed faintly. */
export function readCodexDraft(ansi: string): string | null {
  const lines = ansi.split('\n')
  // eslint-disable-next-line no-control-regex
  const plain = (l: string) => l.replace(/\u001b\[[\d;:]*m/g, '')
  const at = lines.findLastIndex((l) => /^› ?/.test(plain(l)))
  if (at < 0) return null
  // eslint-disable-next-line no-control-regex
  if (/^(?:\u001b\[[\d;:]*m)*›(?:\u001b\[[\d;:]*m|\s)*\u001b\[(?:0;)?2m/.test(lines[at])) return ''
  const end = lines.findIndex((l, i) => i > at && !plain(l).trim())
  return lines.slice(at, end < 0 ? undefined : end).map((l) => plain(l).slice(2).trimEnd()).join('\n').trim()
}

/** The tmux windows that Codex sessions are open in as well: Codex runs in them, on the same service as SparkMan. */
export class CodexWindows extends AgentWindows {
  private readonly screens?: CodexScreens

  constructor({ socket, bin = 'codex', screens, ...rest }: CodexWindowsOptions) {
    super({
      ...rest,
      ...(screens ? { found: (pid) => screens.on(pid) } : {}),
      name: 'Codex',
      draft: readCodexDraft,
      mark: '@sparkman-codex',
      otherwise: 'codex',
      keyOf: (s) => s.threadId,
      // a list of updates would cover the conversation, and an update belongs to the service first
      command: (threadId) => `${quoted(bin)} resume ${quoted(threadId)} -c check_for_update_on_startup=false --remote ${quoted(`unix://${socket}`)}`,
    })
    this.screens = screens
  }

  override async look(force = false): Promise<void> {
    // without it the windows that were opened from here are still known
    await this.screens?.refresh().catch(() => undefined)
    await super.look(force)
  }
}
