import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentEvent, EventEnvelope, ShellRun } from '../../src/host-sessions/protocol.ts'
import { shellText } from '../../src/host-sessions/shell.ts'
import { BusyError } from './host-session.ts'

/** what the page shows of a command that runs */
const SHOWN = 10_000
/** what the agent is told: the start and the end; more wouldn't go into a window, either */
const TOLD_START = 4_000
const TOLD_END = 12_000
/** a command that fills the disk is stopped */
const MOST_BYTES = 200 * 1024 * 1024
const LOOK_MS = 200

/** Text only, the way a terminal would show it: a line that was written anew counts once. */
export const printed = (raw: string): string =>
  raw
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|.)/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/[^\n]*\r(?=[^\n])/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')

/** What stands in a file from `from` on, `most` bytes of it, without a character that is cut in two. */
function partOf(fd: number, from: number, most: number): string {
  const buf = Buffer.alloc(most)
  return buf.toString('utf8', 0, readSync(fd, buf, 0, most, from)).replace(/^\ufffd+|\ufffd+$/g, '')
}

/** The end of what a command has printed; null once its file is gone. */
export function endOf(file: string, most = SHOWN): { text: string; cut: boolean; size: number } | null {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const { size } = fstatSync(fd)
    const from = Math.max(0, size - most * 4)
    const text = printed(partOf(fd, from, size - from))
    return { text: text.slice(-most), cut: from > 0 || text.length > most, size }
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** All of it, or its start and its end. */
export function wholeOf(file: string): string {
  const its = endOf(file, TOLD_START + TOLD_END)
  if (!its) return ''
  const { text, cut, size } = its
  if (!cut) return text.trimEnd()
  const fd = openSync(file, 'r')
  try {
    const start = printed(partOf(fd, 0, Math.min(size, TOLD_START * 4))).slice(0, TOLD_START)
    return `${start.trimEnd()}\n[…]\n${text.slice(-TOLD_END).trimEnd()}`
  } finally {
    closeSync(fd)
  }
}

/** A command that runs, and where it prints to. */
export interface Started {
  file: string
  /** its exit code, or the signal that ended it */
  done: Promise<number | string>
  stop(): void
  /** its output isn't needed any more */
  clean(): void
}
export type StartShell = (command: string, cwd: string) => Started

/** SparkMan's own settings are no business of a command, and a build under NODE_ENV=production leaves half of its tools out. */
const envOf = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([k]) => k !== 'NODE_ENV' && !k.startsWith('SPARKMAN_')))

/** In a shell of its own. It writes to a file: something it leaves running can go on doing that. */
export const startShell: StartShell = (command, cwd) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-shell-'))
  const file = path.join(dir, 'output')
  const out = openSync(file, 'a', 0o600)
  const child = spawn('bash', ['-lc', command], { cwd, env: envOf(process.env), stdio: ['ignore', out, out], detached: true })
  closeSync(out)
  let over = false
  const done = new Promise<number | string>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve(code ?? signal ?? 0))
  }).finally(() => (over = true))
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (!over && child.pid) process.kill(-child.pid, signal)
    } catch {
      // it has just ended
    }
  }
  return {
    file,
    done,
    stop: () => {
      kill('SIGTERM')
      setTimeout(() => kill('SIGKILL'), 3000).unref()
    },
    clean: () => rmSync(dir, { recursive: true, force: true }),
  }
}

interface Live {
  run: ShellRun
  stopping: boolean
  /** it has ended, and only waits to be seen in the conversation */
  over?: boolean
  stop: () => Promise<void> | void
}

/** The commands people run in sessions, one at a time in each: what they print goes to the page right away. */
export class ShellRuns {
  private readonly start: StartShell
  private readonly live = new Map<string, Live>()
  private readonly watchers = new Map<string, Set<(e: AgentEvent) => void>>()

  constructor(start: StartShell = startShell) {
    this.start = start
  }

  busy(id: string): boolean {
    const live = this.live.get(id)
    return live?.run.state === 'running' && !live.over
  }

  private tell(id: string): void {
    const run = this.live.get(id)?.run ?? null
    for (const fn of this.watchers.get(id) ?? []) fn({ kind: 'shell', run: run && { ...run } })
  }

  /** What was stopped stays on the page until something else is said. */
  forget(id: string): void {
    const live = this.live.get(id)
    if (live && live.run.state !== 'running') this.end(id, live, null)
  }

  private begin(id: string, command: string, stop: Live['stop'], window = false): Live {
    if (this.busy(id)) throw new BusyError('A command is still running in this session. Stop it or wait for it first.')
    const live: Live = { run: { id: randomUUID(), command, output: '', at: Date.now(), state: 'running', ...(window ? { window } : {}) }, stopping: false, stop }
    this.live.set(id, live)
    this.tell(id)
    return live
  }

  private show(id: string, live: Live, file: string): number {
    // Claude Code takes the file away when the command is done
    const its = endOf(file)
    if (!its) return 0
    const { text, cut, size } = its
    if (this.live.get(id) === live && text !== live.run.output) {
      Object.assign(live.run, { output: text, cut })
      this.tell(id)
    }
    return size
  }

  private end(id: string, live: Live, how: Partial<ShellRun> | null): void {
    if (this.live.get(id) !== live) return
    if (how) Object.assign(live.run, how)
    else this.live.delete(id)
    this.tell(id)
  }

  /** Runs a command here, and hands what it printed to the agent once it is done; one that was stopped is nobody else's business. */
  run(id: string, command: string, cwd: string, tellAgent: (text: string) => Promise<void>): void {
    let started: Started | null = null
    const live = this.begin(id, command, () => started?.stop())
    try {
      started = this.start(command, cwd)
    } catch (err) {
      this.live.delete(id)
      this.tell(id)
      throw err
    }
    const { file, done, stop, clean } = started
    const timer = setInterval(() => {
      if (this.show(id, live, file) > MOST_BYTES) stop()
    }, LOOK_MS)
    timer.unref()
    void done
      .then((code) => ({ note: code === 0 ? '' : typeof code === 'number' ? `Exit code ${code}` : `Ended by ${code}` }), (err: unknown) => ({ note: err instanceof Error ? err.message : String(err) }))
      .then(async ({ note }) => {
        clearInterval(timer)
        this.show(id, live, file)
        if (live.stopping) return this.end(id, live, { state: 'stopped' })
        try {
          await tellAgent(shellText(command, wholeOf(file), note))
          this.end(id, live, null)
        } catch (err) {
          this.end(id, live, { state: 'untold', error: err instanceof Error ? err.message : String(err) })
        }
      })
      .finally(clean)
  }

  /** Shows a command that a window runs: `find` says where it prints to once it runs, `on` whether it still may start, `running` whether it still does. */
  follow(id: string, command: string, window: { find: () => { file: string; running: () => boolean } | null; on: () => boolean; stop: () => Promise<void> }): void {
    let live: Live | null = null
    let its: { file: string; running: () => boolean } | null = null
    const look = () => {
      its ??= window.find()
      if (!its) return window.on() ? next() : undefined
      if (!live) {
        if (this.busy(id)) return
        live = this.begin(id, command, window.stop, true)
      }
      const running = its.running()
      this.show(id, live, its.file)
      if (running) return next()
      if (live.stopping) return this.end(id, live, { state: 'stopped' })
      // the conversation has it in a moment, and shows it from then on
      const over = live
      over.over = true
      setTimeout(() => this.end(id, over, null), 3000).unref()
    }
    const next = () => void setTimeout(look, LOOK_MS).unref()
    look()
  }

  async stop(id: string): Promise<boolean> {
    const live = this.live.get(id)
    if (!live || !this.busy(id)) return false
    live.stopping = true
    try {
      await live.stop()
    } catch (err) {
      live.stopping = false
      throw err
    }
    return true
  }

  /** The same conversation, with the command that runs in it. */
  along<T extends { eventsAfter(after: number): EventEnvelope[]; subscribe(fn: (env: EventEnvelope) => void, ended?: () => void): () => void }>(id: string, source: T, after: number) {
    // the browser goes on from the last number it was sent
    let seq = after
    const seen = (env: EventEnvelope) => {
      seq = Math.max(seq, env.seq)
      return env
    }
    const now = (event: AgentEvent): EventEnvelope => ({ seq, ts: Date.now(), event })
    return {
      eventsAfter: (from: number) => {
        const events = source.eventsAfter(from).map(seen)
        // also that there is none any more
        return [...events, now({ kind: 'shell', run: this.live.get(id)?.run ?? null })]
      },
      subscribe: (fn: (env: EventEnvelope) => void, ended?: () => void) => {
        const its = this.watchers.get(id) ?? new Set()
        this.watchers.set(id, its)
        const mine = (e: AgentEvent) => fn(now(e))
        its.add(mine)
        const off = source.subscribe((env) => fn(seen(env)), ended)
        return () => {
          off()
          its.delete(mine)
          if (its.size === 0) this.watchers.delete(id)
        }
      },
    }
  }
}
