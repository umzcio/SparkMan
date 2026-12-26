import { AgentWindows, quoted, type AgentWindowsOptions } from '../host-sessions/windows.ts'
import type { CodexScreens } from './screens.ts'

export interface CodexWindowsOptions extends Pick<AgentWindowsOptions, 'tmux' | 'freshMs' | 'tickMs' | 'upMs' | 'stayMs'> {
  /** where the service listens that both sides talk to */
  socket: string
  /** what is on the screens of the windows */
  screens?: CodexScreens
  /** what a shell on this host calls Codex */
  bin?: string
}

/** The tmux windows that Codex sessions are open in as well: Codex runs in them, on the same service as SparkMan. */
export class CodexWindows extends AgentWindows {
  private readonly screens?: CodexScreens

  constructor({ socket, bin = 'codex', screens, ...rest }: CodexWindowsOptions) {
    super({
      ...rest,
      ...(screens ? { found: (pid) => screens.on(pid) } : {}),
      name: 'Codex',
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
