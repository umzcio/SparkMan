import { newPid } from './fake-tmux.ts'
import type { Tmux } from './tmux.ts'

/** A program with a screen that takes keys, in a window of the simulator. */
export interface FakeTui {
  /** it has ended */
  over: boolean
  screen(): string
  paste(text: string): void
  key(k: string): void
  quit(): void
}

/** Scripted stand-in for tmux, whose windows know nothing but one program. `start`: runs what was typed at the prompt of a window. */
export function createFakeScreens<T extends FakeTui>(name: string, start: (typed: string, cwd: string, pid: number) => T | null) {
  const panes: { pane: string; session: string; cwd: string; mark: string; typed: string; tui: T | null }[] = []
  const buffers = new Map<string, string>()
  const pids = new WeakMap<T, number>()
  const live = (p: (typeof panes)[number] | undefined) => (p?.tui && !p.tui.over ? p.tui : null)
  const pidOf = (p: (typeof panes)[number]) => 1000 + panes.indexOf(p)
  const program = (p: (typeof panes)[number]) => (live(p) ? name : 'bash')
  const tmux: Tmux = async (args, input) => {
    const [cmd] = args
    const at = panes.find((p) => p.pane === args[args.indexOf('-t') + 1])
    if (cmd === 'list-sessions') return ['main', ...panes.map((p) => p.session)].join('\n')
    if (cmd === 'list-panes') return panes.map((p) => [p.mark, p.pane, program(p), p.session, p.cwd, pidOf(p)].join('\t')).join('\n')
    if (cmd === 'new-session') {
      const pane = `%${300 + panes.length}`
      panes.push({ pane, session: args[args.indexOf('-s') + 1], cwd: args[args.indexOf('-c') + 1], mark: '', typed: '', tui: null })
      return pane
    }
    if (cmd === 'load-buffer') {
      buffers.set(args[args.indexOf('-b') + 1], input ?? '')
      return ''
    }
    if (!at) throw new Error(`no such window: ${args.join(' ')}`)
    const tui = live(at)
    if (cmd === 'set-option') at.mark = args.includes('-u') ? '' : args.at(-1)!
    if (cmd === 'display-message') return args.at(-1)!.replace('#{pane_current_command}', program(at)).replace('#{pane_pid}', String(pidOf(at))).replace('#{pane_in_mode}', '0')
    if (cmd === 'capture-pane') return tui?.screen() ?? '$'
    if (cmd === 'paste-buffer') tui?.paste(buffers.get(args[args.indexOf('-b') + 1]) ?? '')
    if (cmd === 'send-keys' && args.includes('-l')) at.typed = args.at(-1)!
    else if (cmd === 'send-keys') {
      const key = args.at(-1)!
      if (tui) tui.key(key)
      else if (key === 'Enter') at.tui = start(at.typed, at.cwd, pidOf(at))
    }
    return ''
  }
  return {
    tmux,
    /** a program is known by its window, and told to end like this */
    program: (shell: number) => {
      const its = live(panes[shell - 1000])
      if (!its) return shell
      if (!pids.has(its)) pids.set(its, newPid())
      return pids.get(its)!
    },
    end: (pid: number) => void setTimeout(() => panes.find((p) => p.tui && pids.get(p.tui) === pid)?.tui?.quit(), 30),
    /** what runs in the window whose shell is `pid` */
    on: (pid: number) => live(panes[pid - 1000]),
    /** somebody starts it in a tmux session of their own */
    byHand: (session: string, cwd: string, typed: string): T => {
      const p: (typeof panes)[number] = { pane: `%${300 + panes.length}`, session, cwd, mark: '', typed, tui: null }
      panes.push(p)
      return (p.tui = start(typed, cwd, pidOf(p))!)
    },
    all: () => panes.flatMap((p) => live(p) ?? []),
    /** nothing writes any more */
    quit: () => panes.forEach((p) => p.tui && (p.tui.over = true)),
  }
}
