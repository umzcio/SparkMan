import type { TmuxWindow } from '../../src/host-sessions/protocol.ts'
import { BusyError } from '../host-sessions/host-session.ts'
import { newWindow, runTmux, SHELL, tmuxSessions, type Tmux } from '../host-sessions/tmux.ts'

/** which thread a window was opened for */
const THREAD = '@sparkman-codex'

export interface CodexWindowsOptions {
  /** where the service listens that both sides talk to */
  socket: string
  /** what a shell on this host calls Codex */
  bin?: string
  tmux?: Tmux
  /** how old the list of windows may be */
  freshMs?: number
  tickMs?: number
  /** how long Codex may take to come up */
  upMs?: number
  /** how long it has to have run before it counts as up: one that can't open the thread ends at once */
  stayMs?: number
}

const quoted = (s: string) => (/^[\w./:@=-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`)
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The tmux windows that Codex sessions are open in as well: Codex runs in them, on the same service as SparkMan. */
export class CodexWindows {
  private readonly tmux: Tmux
  private readonly opts: CodexWindowsOptions
  private there = new Map<string, TmuxWindow>()
  private lookedAt = 0

  constructor(opts: CodexWindowsOptions) {
    this.opts = opts
    this.tmux = opts.tmux ?? runTmux
  }

  /** The window of a thread, as of the last look. */
  of(threadId: string | undefined): TmuxWindow | undefined {
    return threadId === undefined ? undefined : this.there.get(threadId)
  }

  private async panes(): Promise<{ thread: string; window: TmuxWindow; program: string; folder: string }[]> {
    const lines = (await this.tmux(['list-panes', '-a', '-F', `#{${THREAD}}\t#{pane_id}\t#{pane_current_command}\t#{session_name}\t#{pane_current_path}`]).catch(() => '')).split('\n')
    return lines.flatMap((line) => {
      const [thread, pane, program = '', session, folder = ''] = line.split('\t')
      return thread && pane && session ? [{ thread, window: { session, pane }, program, folder }] : []
    })
  }

  /** Which windows there are now: one whose Codex has ended doesn't count. */
  async look(force = false): Promise<void> {
    if (!force && Date.now() - this.lookedAt < (this.opts.freshMs ?? 1500)) return
    this.lookedAt = Date.now()
    this.there = new Map((await this.panes()).filter((p) => !SHELL.test(p.program)).map((p) => [p.thread, p.window]))
  }

  /** Throws when no window can be opened on this host. */
  async check(): Promise<void> {
    await tmuxSessions(this.tmux)
  }

  /** What opens a thread in any terminal of this host. */
  command(threadId: string): string {
    // a list of updates would cover the conversation, and an update belongs to the service first
    return `${quoted(this.opts.bin ?? 'codex')} resume ${quoted(threadId)} -c check_for_update_on_startup=false --remote ${quoted(`unix://${this.opts.socket}`)}`
  }

  /** Opens a thread in tmux: in the window it has, else in the one it had, else in a new one. */
  async open(threadId: string, name: string, cwd: string): Promise<TmuxWindow> {
    await this.look(true)
    const open = this.of(threadId)
    if (open) return open
    const left = (await this.panes()).find((p) => p.thread === threadId && p.folder === cwd)
    const to = left?.window ?? (await newWindow(this.tmux, name, cwd, 'codex'))
    if (left) await this.tmux(['send-keys', '-t', to.pane, 'C-u'])
    else await this.tmux(['set-option', '-p', '-t', to.pane, THREAD, threadId])
    await this.tmux(['send-keys', '-t', to.pane, '-l', this.command(threadId)])
    await this.tmux(['send-keys', '-t', to.pane, 'Enter'])
    const { tickMs = 200, upMs = 10_000, stayMs = 1500 } = this.opts
    let since: number | null = null
    for (const end = Date.now() + upMs; Date.now() < end; await nap(tickMs)) {
      const program = await this.tmux(['display-message', '-p', '-t', to.pane, '#{pane_current_command}']).catch(() => '')
      if (!program) break
      if (!SHELL.test(program)) since ??= Date.now()
      else if (since !== null) break
      if (since !== null && Date.now() - since >= stayMs) {
        await this.look(true)
        return to
      }
    }
    throw new BusyError(`Codex didn’t start in tmux ${to.session}. The window is still there, and what it says may tell why.`)
  }
}
