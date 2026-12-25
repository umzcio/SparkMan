import { execFile } from 'node:child_process'
import type { TmuxWindow } from '../../src/host-sessions/protocol.ts'
import { BusyError } from './host-session.ts'

export type Tmux = (args: string[], input?: string) => Promise<string>

/** The tmux of this host. */
export const runTmux: Tmux = (args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile('tmux', args, { timeout: 5000 }, (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout.trimEnd())))
    // it can be gone before it has read anything
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(input ?? '')
  })

/** what a window runs when nothing else is in it */
export const SHELL = /^-?(?:bash|zsh|fish|sh|dash)$/

/** The names of the tmux sessions there are. Started from here, tmux itself would end with this service: only one that is there already is any use. */
export async function tmuxSessions(tmux: Tmux): Promise<Set<string>> {
  const names = new Set((await tmux(['list-sessions', '-F', '#{session_name}']).catch(() => '')).split('\n').filter(Boolean))
  if (names.size === 0) throw new BusyError('tmux isn’t running on this host. Start it, or start the session yourself in a terminal.')
  return names
}

/** A new tmux session with a shell in `cwd`, named after `wanted` or, when that is taken, with a number after it. */
export async function newWindow(tmux: Tmux, wanted: string, cwd: string, otherwise: string): Promise<TmuxWindow> {
  const taken = await tmuxSessions(tmux)
  const base = wanted.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || otherwise
  let name = base
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`
  return { session: name, pane: await tmux(['new-session', '-d', '-P', '-F', '#{pane_id}', '-s', name, '-c', cwd]) }
}
