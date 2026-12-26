import { readdirSync, readFileSync, readlinkSync } from 'node:fs'
import path from 'node:path'
import type { AntigravityMode, Effort } from '../../src/host-sessions/protocol.ts'
import { AgentWindows, quoted, type AgentWindowsOptions } from '../host-sessions/windows.ts'
import { linesIn } from './log.ts'
import { AgyWindow, type AgyWindowEvents, type AgyWindowOptions } from './window.ts'

export interface AntigravityWindowsOptions extends Pick<AgentWindowsOptions, 'tmux' | 'freshMs' | 'tickMs' | 'upMs'>, Pick<AgyWindowOptions, 'everyMs'> {
  /** where Antigravity keeps what is its own */
  home: string
  /** what a shell on this host calls it */
  bin?: string
  /** the conversations that are open in the programs below this process */
  held?: (pid: number) => string[]
  /** how often a window is looked at while something is typed */
  typeMs?: number
}

/** How it is started in a window. */
export interface AgyStart {
  cwd: string
  model: string | null
  effort?: Effort
  mode: AntigravityMode
  /** where the pictures and files of the session are, which it may read without asking */
  filesDir?: string
}

const ID = /^[\w-]+$/

/** For one start only: whoever begins a session in a folder here trusts it, on the page as well. The rules somebody saved stay as they are. */
function settingsFor({ cwd, filesDir }: AgyStart, home: string): Record<string, unknown> {
  if (!filesDir) return { trustedWorkspaces: [cwd] }
  let saved: { allow?: unknown } = {}
  try {
    saved = (JSON.parse(readFileSync(path.join(home, 'settings.json'), 'utf8')) as { permissions?: typeof saved }).permissions ?? {}
  } catch {
    // none
  }
  return { trustedWorkspaces: [cwd], permissions: { ...saved, allow: [...(Array.isArray(saved.allow) ? (saved.allow as unknown[]) : []), `read_file(${filesDir})`] } }
}

/** The conversations that a process and those it started have open: Antigravity keeps the file of each open. */
export function conversationsOf(pid: number): string[] {
  const found: string[] = []
  const left = [pid]
  for (let n = 0; left.length > 0 && n < 50; n++) {
    const p = left.pop()!
    try {
      left.push(...readFileSync(`/proc/${p}/task/${p}/children`, 'utf8').split(' ').filter(Boolean).map(Number))
      for (const fd of readdirSync(`/proc/${p}/fd`)) {
        try {
          const id = /\/conversations\/([\w-]+)\.db$/.exec(readlinkSync(`/proc/${p}/fd/${fd}`))?.[1]
          if (id && !found.includes(id)) found.push(id)
        } catch {
          // closed meanwhile
        }
      }
    } catch {
      // ended meanwhile
    }
  }
  return found
}

/**
 * The tmux windows that Antigravity sessions are open in. Two programs on one conversation don't see each other, so the
 * CLI in the window is the only one then: SparkMan reads what it writes down, looks at its screen, and types there.
 */
export class AntigravityWindows extends AgentWindows {
  private readonly own: AntigravityWindowsOptions
  private readonly starts = new Map<string, AgyStart>()
  private readonly held: (pid: number) => string[]
  /** a conversation is open in a window */
  follow: (conversation: string) => Promise<void> = async () => undefined
  /** the conversations that had one when SparkMan went away */
  before: () => string[] = () => []

  constructor(opts: AntigravityWindowsOptions) {
    const { tmux, freshMs, tickMs, upMs, bin = 'agy' } = opts
    const held = opts.held ?? conversationsOf
    super({
      ...Object.fromEntries(Object.entries({ tmux, freshMs, tickMs, upMs }).filter(([, v]) => v !== undefined)),
      name: 'Antigravity',
      mark: '@sparkman-agy',
      otherwise: 'antigravity',
      keyOf: (s) => s.threadId,
      command: (id) => {
        const s = this.starts.get(id)
        return [
          quoted(bin), '--conversation', quoted(id),
          ...(s?.model ? ['--model', quoted(s.model)] : []),
          ...(s?.effort ? ['--effort', s.effort] : []),
          ...(s && s.mode !== 'default' ? ['--mode', s.mode] : []),
          ...(s ? ['--settings', quoted(JSON.stringify(settingsFor(s, opts.home)))] : []),
        ].join(' ')
      },
      up: (id, pid) => held(pid).includes(id),
      opened: (id) => this.follow(id),
    })
    this.own = opts
    this.held = held
  }

  private log(conversation: string): string {
    if (!ID.test(conversation)) throw new Error('Unknown conversation')
    return path.join(this.own.home, 'brain', conversation, '.system_generated', 'logs', 'transcript_full.jsonl')
  }

  /** How much of a conversation is written down by now. */
  written(conversation: string): number {
    return linesIn(this.log(conversation))
  }

  /** What was written down after that. */
  logOf(conversation: string): string {
    return this.log(conversation)
  }

  prepare(conversation: string, start: AgyStart): void {
    this.starts.set(conversation, start)
  }

  /** Whether the window went on with another conversation, too: after /clear or /resume there. */
  async others(conversation: string): Promise<boolean> {
    const at = this.of(conversation)
    const pid = at ? Number(await this.tmux(['display-message', '-p', '-t', at.pane, '#{pane_pid}']).catch(() => '')) : 0
    return pid > 0 && this.held(pid).some((id) => id !== conversation)
  }

  /** This conversation isn't what the window is for any more. */
  async forget(conversation: string): Promise<void> {
    const at = this.of(conversation)
    if (at) await this.tmux(['set-option', '-p', '-u', '-t', at.pane, '@sparkman-agy']).catch(() => '')
    await this.look(true)
  }

  /** Takes part in the window of a conversation; null when it has none. */
  join(conversation: string, after: number, on: AgyWindowEvents): AgyWindow | null {
    const at = this.of(conversation)
    if (!at) return null
    const { everyMs, typeMs } = this.own
    return new AgyWindow({ tmux: this.tmux, pane: at.pane, name: `tmux ${at.session}`, log: this.log(conversation), after, ...(everyMs ? { everyMs } : {}), ...(typeMs ? { tickMs: typeMs } : {}) }, on)
  }

  /** Follows the windows that are there, now and from now on. */
  watch(everyMs = 2000): () => void {
    let first = true
    const look = async () => {
      await this.look()
      const gone = first ? this.before() : []
      first = false
      for (const id of new Set([...this.keys(), ...gone])) await this.follow(id).catch((err: unknown) => console.warn(`[antigravity] a window couldn’t be followed: ${err instanceof Error ? err.message : String(err)}`))
    }
    void look()
    const timer = setInterval(() => void look(), everyMs)
    timer.unref()
    return () => clearInterval(timer)
  }
}
