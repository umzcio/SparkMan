import { execFile } from 'node:child_process'
import { readFileSync, readlinkSync, statSync } from 'node:fs'
import path from 'node:path'
import type { AgentVersions, SessionUpdate } from '../../src/host-sessions/protocol.ts'
import { later, type AgentName } from './agent-updates.ts'
import { BusyError, type HostSession } from './host-session.ts'
import type { AgentWindows } from './windows.ts'

/** The process that has the terminal of a window; `pid`: the one the window was opened with. */
export function inFrontOf(pid: number): number | null {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const front = Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[5])
    return front > 0 ? front : null
  } catch {
    return null
  }
}

/** they run a program that has a version of its own */
const RUNS_OTHERS = /^(?:node|bun|deno|python[\d.]*|sh|bash|env)$/
const ask = (bin: string) => new Promise<string>((resolve, reject) => execFile(bin, ['--version'], { timeout: 20_000 }, (err, out) => (err ? reject(err) : resolve(out))).stdin?.end())

/** The version of a running program: of the file it was started from, also when that has been replaced since. */
export function createRunningVersion(run: (bin: string) => Promise<string> = ask): (pid: number) => Promise<string | null> {
  const known = new Map<string, Promise<string | null>>()
  return async (pid) => {
    const exe = `/proc/${pid}/exe`
    try {
      if (RUNS_OTHERS.test(path.basename(readlinkSync(exe).replace(/ \(deleted\)$/, '')))) return null
      const { dev, ino, mtimeMs } = statSync(exe)
      const key = `${dev}:${ino}:${mtimeMs}`
      if (!known.has(key)) known.set(key, run(exe).then((said) => /\d+\.\d+[\w.+-]*/.exec(said)?.[0] ?? null, () => null))
      return await known.get(key)!
    } catch {
      return null
    }
  }
}

const FRESH_MS = 15_000

/** Whether a later version than the one that runs is on this machine: the last answer at once, and a new look now and then. */
export class Installed {
  private readonly versions: () => Promise<AgentVersions>
  private readonly now: () => number
  private known: AgentVersions = {}
  private at = -Infinity

  constructor(versions: () => Promise<AgentVersions>, now: () => number = Date.now) {
    this.versions = versions
    this.now = now
    this.look()
  }

  /** Something was just updated. */
  changed(): void {
    this.at = -Infinity
    this.look()
  }

  private look(): void {
    if (this.now() - this.at < FRESH_MS) return
    this.at = this.now()
    this.versions().then((v) => (this.known = v), () => undefined)
  }

  newer(agent: AgentName, runs: string | null | undefined): Pick<SessionUpdate, 'from' | 'to'> | undefined {
    this.look()
    const to = this.known[agent]
    return runs && to && later(to, runs) ? { from: runs, to } : undefined
  }
}

export interface Restart {
  /** nothing of it is at work; null when it doesn't run any more */
  done: () => boolean | null
  run: () => Promise<void>
}

/** how long a session may take to notice that its window has closed */
const LET_GO_MS = 10_000

/** Ends the agent in a session's window and opens the same conversation there again. What stood unsent in its message box is put back. */
export async function reopenIn(windows: AgentWindows, session: HostSession, open: (session: HostSession) => Promise<unknown>): Promise<void> {
  const key = () => windows.keyOf(session.summary) ?? ''
  session.restarting = true
  let draft = ''
  try {
    draft = await windows.leave(key())
    for (const until = Date.now() + LET_GO_MS; session.windowed && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50))
    await open(session)
    if (draft) await windows.restore(key(), draft)
  } catch (err) {
    throw draft ? new BusyError(`${err instanceof Error ? err.message : String(err)} This stood in its message box: ${draft}`) : err
  } finally {
    session.restarting = false
  }
}

/** Sessions that close and open again with a new version: now, or once they are done. */
export class Restarts {
  private readonly everyMs: number
  private readonly asked = new Map<string, { state: 'waiting' | 'now'; timer?: NodeJS.Timeout }>()
  private readonly why = new Map<string, string>()

  constructor(everyMs = 1000) {
    this.everyMs = everyMs
  }

  of(id: string): SessionUpdate['restart'] {
    return this.asked.get(id)?.state
  }

  /** Why the last one didn't work. */
  failed(id: string): string | undefined {
    return this.why.get(id)
  }

  /** `wait`: when it is done; otherwise it has to be done now. False when it isn't. */
  ask(id: string, wait: boolean, its: Restart): boolean {
    if (this.asked.get(id)?.state === 'now') return true
    const done = its.done()
    if (!done && !wait) return false
    this.cancel(id)
    this.why.delete(id)
    if (done) this.now(id, its)
    else this.later(id, its)
    return true
  }

  cancel(id: string): void {
    const its = this.asked.get(id)
    if (its?.state !== 'waiting') return
    clearTimeout(its.timer)
    this.asked.delete(id)
  }

  close(): void {
    for (const id of [...this.asked.keys()]) this.cancel(id)
  }

  private later(id: string, its: Restart): void {
    const timer = setTimeout(() => {
      const done = its.done()
      // it was closed meanwhile: opened again, it has the new version by itself
      if (done === null) this.asked.delete(id)
      else if (done) this.now(id, its)
      else this.later(id, its)
    }, this.everyMs)
    timer.unref()
    this.asked.set(id, { state: 'waiting', timer })
  }

  private now(id: string, its: Restart): void {
    this.asked.set(id, { state: 'now' })
    its.run().then(
      () => this.asked.delete(id),
      (err: unknown) => {
        this.asked.delete(id)
        this.why.set(id, err instanceof Error ? err.message : String(err))
      },
    )
  }
}
