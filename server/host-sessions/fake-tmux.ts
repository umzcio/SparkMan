import type { Tmux } from './tmux.ts'

/** What runs in a window of the simulator. */
export interface FakeProgram {
  /** Enter was pressed there */
  enter?: () => void
  /** it was told to end */
  end?: () => void
}

let lastPid = 50_000
/** Every program that starts in a window here is another process. */
export const newPid = () => ++lastPid

/** Scripted stand-in for tmux. `start`: runs what was typed at the prompt of a window; null when nothing came of it. */
export function createFakeTmux(program: string, start: (typed: string, ended: () => void, pid: number) => FakeProgram | null, open: { session: string; cwd: string; /** what runs there */ runs?: (ended: () => void, pid: number) => FakeProgram }[] = []): { tmux: Tmux; program: (pid: number) => number; end: (pid: number) => void } {
  const panes: { pane: string; session: string; cwd: string; mark: string; typed: string; runs: FakeProgram | null }[] = open.map(({ session, cwd }, i) => ({ session, cwd, pane: `%${100 + i}`, mark: '', typed: '', runs: {} }))
  const pids = new WeakMap<FakeProgram, number>()
  open.forEach(({ runs }, i) => runs && (panes[i].runs = runs(() => (panes[i].runs = null), 100 + i)))
  const tmux: Tmux = async (args) => {
    const [cmd] = args
    const at = panes.find((p) => p.pane === args[args.indexOf('-t') + 1])
    if (cmd === 'list-sessions') return ['main', ...panes.map((p) => p.session)].join('\n')
    if (cmd === 'list-panes') return panes.map((p) => [p.mark, p.pane, p.runs ? program : 'bash', p.session, p.cwd, 100 + panes.indexOf(p)].join('\t')).join('\n')
    if (cmd === 'new-session') {
      const pane = `%${200 + panes.length}`
      panes.push({ pane, session: args[args.indexOf('-s') + 1], cwd: args[args.indexOf('-c') + 1], mark: '', typed: '', runs: null })
      return pane
    }
    if (!at) throw new Error(`no such window: ${args.join(' ')}`)
    if (cmd === 'capture-pane') return '\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m'
    if (cmd === 'set-option') at.mark = args.at(-1)!
    if (cmd === 'display-message') return at.runs ? program : 'bash'
    if (cmd === 'send-keys' && args.includes('-l')) at.typed = args.at(-1)!
    if (cmd === 'send-keys' && args.at(-1) === 'Enter') {
      if (at.runs) at.runs.enter?.()
      else at.runs = start(at.typed, () => (at.runs = null), 100 + panes.indexOf(at))
    }
    return ''
  }
  return {
    tmux,
    program: (shell) => {
      const its = panes[shell - 100]?.runs
      if (!its) return shell
      if (!pids.has(its)) pids.set(its, newPid())
      return pids.get(its)!
    },
    end: (pid) => {
      const p = panes.find((x) => x.runs && pids.get(x.runs) === pid)
      const its = p?.runs
      setTimeout(() => (its?.end ? its.end() : p && (p.runs = null)), 30)
    },
  }
}
