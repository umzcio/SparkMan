import type { SessionSummary, TmuxWindow } from '../../src/host-sessions/protocol.ts'
import { BusyError } from './host-session.ts'
import { newWindow, runTmux, SHELL, tmuxSessions, type Tmux } from './tmux.ts'

export interface AgentWindowsOptions {
  /** what the page calls the program in the windows */
  name: string
  /** the tmux option that says which session a window was opened for */
  mark: string
  /** what a tmux session is called when nothing else is known */
  otherwise: string
  /** what a session is known by in its window, once there is something */
  keyOf: (s: SessionSummary) => string | undefined
  /** what opens a session in any terminal of this host */
  command: (key: string) => string
  /** whether its program is up in the window whose shell is `pid`; without this, one that has run for `stayMs` is */
  up?: (key: string, pid: number) => boolean
  /** what a window that nobody opened from here has open, or one that went on with something else; undefined leaves it as it is */
  found?: (pid: number, key: string) => string | undefined
  /** a window has just come up */
  opened?: (key: string) => Promise<void>
  tmux?: Tmux
  /** how old the list of windows may be */
  freshMs?: number
  tickMs?: number
  /** how long the program may take to come up */
  upMs?: number
  /** how long it has to have run before it counts as up: one that can't open the session ends at once */
  stayMs?: number
}

export const quoted = (s: string) => (/^[\w./:@=-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`)
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The tmux windows that sessions of one agent are open in as well as here. */
export class AgentWindows {
  readonly otherwise: string
  readonly keyOf: AgentWindowsOptions['keyOf']
  protected readonly tmux: Tmux
  private readonly opts: AgentWindowsOptions
  private there = new Map<string, TmuxWindow>()
  private lookedAt = 0

  constructor(opts: AgentWindowsOptions) {
    this.opts = opts
    this.otherwise = opts.otherwise
    this.keyOf = opts.keyOf
    this.tmux = opts.tmux ?? runTmux
  }

  /** The window of a session, as of the last look. */
  of(key: string | undefined): TmuxWindow | undefined {
    return key === undefined ? undefined : this.there.get(key)
  }

  private async panes(): Promise<{ key: string; window: TmuxWindow; program: string; folder: string; pid: number }[]> {
    const lines = (await this.tmux(['list-panes', '-a', '-F', `#{${this.opts.mark}}\t#{pane_id}\t#{pane_current_command}\t#{session_name}\t#{pane_current_path}\t#{pane_pid}`]).catch(() => '')).split('\n')
    return lines.flatMap((line) => {
      const [key, pane, program = '', session, folder = '', pid] = line.split('\t')
      return pane && session ? [{ key, window: { session, pane }, program, folder, pid: Number(pid) }] : []
    })
  }

  /** Which windows there are now: one whose program has ended doesn't count. */
  async look(force = false): Promise<void> {
    if (!force && Date.now() - this.lookedAt < (this.opts.freshMs ?? 1500)) return
    this.lookedAt = Date.now()
    const panes = (await this.panes()).filter((p) => !SHELL.test(p.program))
    for (const p of this.opts.found ? panes : []) {
      const key = this.opts.found!(p.pid, p.key)
      if (key === undefined || key === p.key) continue
      p.key = key
      await this.tmux(['set-option', '-p', '-t', p.window.pane, this.opts.mark, key]).catch(() => '')
    }
    this.there = new Map(panes.filter((p) => p.key && this.opts.up?.(p.key, p.pid) !== false).map((p) => [p.key, p.window]))
  }

  /** Throws when no window can be opened on this host. */
  async check(): Promise<void> {
    await tmuxSessions(this.tmux)
  }

  /** The sessions that have a window, as of the last look. */
  keys(): string[] {
    return [...this.there.keys()]
  }

  command(key: string): string {
    return this.opts.command(key)
  }

  /** Enter, in the window of a session. */
  async enter(key: string): Promise<void> {
    await this.look(true)
    const window = this.of(key)
    if (!window) throw new BusyError('Its window isn’t in tmux.')
    await this.tmux(['send-keys', '-t', window.pane, 'Enter'])
  }

  /** Opens a session in tmux: in the window it has, else in the one it had, else in a new one. */
  async open(key: string, name: string, cwd: string): Promise<TmuxWindow> {
    await this.look(true)
    const open = this.of(key)
    if (open) return open
    const left = (await this.panes()).find((p) => p.key === key && p.folder === cwd && SHELL.test(p.program))
    const to = left?.window ?? (await newWindow(this.tmux, name, cwd, this.otherwise))
    if (left) await this.tmux(['send-keys', '-t', to.pane, 'C-u'])
    else await this.tmux(['set-option', '-p', '-t', to.pane, this.opts.mark, key])
    await this.tmux(['send-keys', '-t', to.pane, '-l', this.command(key)])
    await this.tmux(['send-keys', '-t', to.pane, 'Enter'])
    const { tickMs = 200, upMs = 10_000, stayMs = 1500, up } = this.opts
    let since: number | null = null
    for (const end = Date.now() + upMs; Date.now() < end; await nap(tickMs)) {
      const [program, pid] = (await this.tmux(['display-message', '-p', '-t', to.pane, '#{pane_current_command}\t#{pane_pid}']).catch(() => '')).split('\t')
      if (!program) break
      if (!SHELL.test(program)) since ??= Date.now()
      else if (since !== null) break
      if (since !== null && (up ? up(key, Number(pid)) : Date.now() - since >= stayMs)) {
        await this.opts.opened?.(key)
        await this.look(true)
        return to
      }
    }
    throw new BusyError(`${this.opts.name} didn’t start in tmux ${to.session}. The window is still there, and what it says may tell why.`)
  }
}
