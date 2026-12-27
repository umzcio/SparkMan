import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AntigravityMode, Effort } from '../../src/host-sessions/protocol.ts'
import { AgentWindows, quoted, type AgentWindowsOptions } from '../host-sessions/windows.ts'
import { linesIn } from '../host-sessions/tail.ts'
import { AgyRecords, conversationOn } from './records.ts'
import { AgyWindow, type AgyWindowEvents, type AgyWindowOptions } from './window.ts'

export interface AntigravityWindowsOptions extends Pick<AgentWindowsOptions, 'tmux' | 'freshMs' | 'tickMs' | 'upMs'>, Pick<AgyWindowOptions, 'everyMs'> {
  /** where Antigravity keeps what is its own */
  home: string
  /** what a shell on this host calls it */
  bin?: string
  /** the conversation on the screen of the program below this process */
  on?: (pid: number) => string | null
  /** what Antigravity keeps about its conversations */
  records?: AgyRecords
  /** where the settings for a start are put: with all the rules somebody saved, they are too long to type, and nobody else's business */
  startsDir?: string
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

/**
 * The tmux windows that Antigravity sessions are open in. Two programs on one conversation don't see each other, so the
 * CLI in the window is the only one then: SparkMan reads what it writes down, looks at its screen, and types there.
 */
export class AntigravityWindows extends AgentWindows {
  private readonly own: AntigravityWindowsOptions
  private readonly starts = new Map<string, AgyStart>()
  private readonly on: (pid: number) => string | null
  /** where each was seen last */
  private readonly was = new Map<string, string>()
  readonly records: AgyRecords
  /** a conversation is open in a window */
  follow: (conversation: string) => Promise<void> = async () => undefined
  /** the list of windows is up to date */
  looked: () => void = () => undefined
  /** the conversations that had one when SparkMan went away */
  before: () => string[] = () => []

  constructor(opts: AntigravityWindowsOptions) {
    const { tmux, freshMs, tickMs, upMs, bin = 'agy' } = opts
    const on = opts.on ?? ((pid: number) => conversationOn(pid, opts.home))
    const records = opts.records ?? new AgyRecords(opts.home)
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
          ...(s ? ['--settings', quoted(this.settingsFile(id, s))] : []),
        ].join(' ')
      },
      up: (id, pid) => on(pid) === id,
      // one without a word in it is nobody's session yet; Antigravity's own list has it a moment after the first one
      found: (pid) => {
        const now = on(pid)
        return now && records.writtenAt(now) > 0 && records.of(now) ? now : undefined
      },
      opened: (id) => this.follow(id),
    })
    this.own = opts
    this.on = on
    this.records = records
  }

  private log(conversation: string): string {
    return this.records.log(conversation)
  }

  /** How much of a conversation is written down by now. */
  written(conversation: string): number {
    return linesIn(this.log(conversation))
  }

  /** What was written down after that. */
  logOf(conversation: string): string {
    return this.log(conversation)
  }

  private startsDir(): string {
    return this.own.startsDir ?? path.join(os.tmpdir(), `sparkman-agy-${process.getuid?.() ?? ''}`)
  }

  private settingsFile(conversation: string, start: AgyStart): string {
    const dir = this.startsDir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = path.join(dir, `${conversation}.json`)
    writeFileSync(file, JSON.stringify(settingsFor(start, this.own.home)), { mode: 0o600 })
    return file
  }

  prepare(conversation: string, start: AgyStart): void {
    this.starts.set(conversation, start)
  }

  override async look(force = false): Promise<void> {
    await super.look(force)
    for (const id of this.keys()) this.was.set(id, this.of(id)!.pane)
  }

  /** Whether the window it was in has another conversation on its screen by now: after /clear or /resume there. */
  async others(conversation: string): Promise<boolean> {
    const pane = this.of(conversation)?.pane ?? this.was.get(conversation)
    const pid = pane ? Number(await this.tmux(['display-message', '-p', '-t', pane, '#{pane_pid}']).catch(() => '')) : 0
    const now = pid > 0 ? this.on(pid) : null
    return now !== null && now !== conversation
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
      // those whose window is gone, or has something else on its screen: they have a last look, too
      const gone = [...(first ? this.before() : []), ...[...this.was.keys()].filter((id) => !this.of(id))]
      first = false
      for (const id of new Set([...this.keys(), ...gone])) await this.follow(id).catch((err: unknown) => console.warn(`[antigravity] a window couldn’t be followed: ${err instanceof Error ? err.message : String(err)}`))
      for (const id of gone) {
        if (this.of(id)) continue
        this.was.delete(id)
        rmSync(path.join(this.startsDir(), `${id}.json`), { force: true })
      }
      this.looked()
    }
    void look()
    const timer = setInterval(() => void look(), everyMs)
    timer.unref()
    return () => clearInterval(timer)
  }
}
