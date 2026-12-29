import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import path from 'node:path'
import type { SessionSummary } from '../../src/host-sessions/protocol.ts'
import { AgentWindows, quoted, type AgentWindowsOptions } from '../host-sessions/windows.ts'
import { Lines, OmpClient, type OmpStart, type OmpTransport } from './rpc.ts'
import { ASK_TOOL } from './tools.ts'
import type { HostTool, OmpFrame } from './types.ts'

export interface OmpWindowsOptions extends Pick<AgentWindowsOptions, 'tmux' | 'freshMs' | 'tickMs' | 'upMs' | 'program' | 'end'> {
  /** where the sockets of the windows are, and what starts each one; only this user can look into it */
  dir: string
  bin: string
  env: Record<string, string>
  /** the extension omp loads there */
  bridge: string
  /** the lookups it can make through SparkMan */
  lookups?: () => HostTool[]
  /** what omp calls the conversation in the window whose shell is `pid`; without this, those are asked that SparkMan follows */
  found?: (pid: number) => string | undefined
}

/** Whether a process is another one, or was started by it. */
function within(pid: number, top: number): boolean {
  for (let p = pid, n = 0; p > 1 && n < 20; n++) {
    if (p === top) return true
    try {
      p = Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/status`, 'utf8'))?.[1] ?? 0)
    } catch {
      return false
    }
  }
  return false
}

/** what a terminal is told about by its own environment */
const TERMINAL = ['TERM', 'COLORTERM', 'TERM_PROGRAM', 'TMUX', 'TMUX_PANE', 'LANG', 'LC_ALL']
const ID = /^[\w-]+$/

/**
 * The tmux windows that omp sessions are open in as well. omp runs in the window then, and not here: SparkMan talks to
 * it through the socket of bridge.ts, which is there exactly as long as omp has the session open.
 */
export class OmpWindows extends AgentWindows {
  private readonly own: OmpWindowsOptions
  /** a window has come up, or was there before SparkMan was */
  follow: (id: string) => Promise<void> = async () => undefined
  /** what omp itself calls a session here, which its window has when omp came back to it by itself */
  alias: (id: string) => string | undefined = () => undefined
  /** the same the other way round */
  known: (name: string) => string | undefined = () => undefined
  /** the omp that has a session open */
  private readonly pids = new Map<string, number>()

  constructor(opts: OmpWindowsOptions) {
    const { dir, tmux, freshMs, tickMs, upMs, program, end } = opts
    super({
      ...Object.fromEntries(Object.entries({ tmux, freshMs, tickMs, upMs, program, end }).filter(([, v]) => v !== undefined)),
      name: 'omp',
      mark: '@sparkman-omp',
      otherwise: 'omp',
      keyOf: (s: SessionSummary) => s.id,
      command: (id) => `sh ${quoted(path.join(dir, `${id}.sh`))}`,
      up: (id) => this.has(id),
      opened: (id) => this.follow(id),
      // one that somebody started, or that went on with another conversation
      found: (pid) => {
        if (!opts.found) return [...this.pids].find(([, p]) => within(p, pid))?.[0]
        const name = opts.found(pid)
        return name && (this.known(name) ?? name)
      },
    })
    this.own = opts
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
  }

  private socket(id: string): string {
    if (!ID.test(id)) throw new Error('Unknown session')
    const own = path.join(this.own.dir, `${id}.sock`)
    const other = this.alias(id)
    return other && ID.test(other) && !existsSync(own) ? path.join(this.own.dir, `${other}.sock`) : own
  }

  at(id: string, pid: number | null): void {
    if (pid === null) this.pids.delete(id)
    else this.pids.set(id, pid)
  }

  /** Asks the omp behind a socket nobody here knows what it has open. */
  async hello(id: string): Promise<{ cwd: string; session: string; sessionFile: string | null }> {
    const client = new OmpClient(this.link(id), { frame: () => undefined, end: () => undefined })
    try {
      await client.ready
      return await client.request('hello', {}, 5000)
    } finally {
      client.close()
    }
  }

  /** omp says it itself, with the breaks somebody made in it. */
  protected override async unsent(id: string): Promise<string | null> {
    const client = new OmpClient(this.link(id), { frame: () => undefined, end: () => undefined })
    try {
      await client.ready
      return (await client.request<{ text: string }>('typed', {}, 5000)).text
    } finally {
      client.close()
    }
  }

  /** The sessions omp has open in a window. */
  ids(): string[] {
    return readdirSync(this.own.dir).flatMap((f) => (f.endsWith('.sock') ? [this.known(f.slice(0, -5)) ?? f.slice(0, -5)] : []))
  }

  has(id: string): boolean {
    return existsSync(this.socket(id))
  }

  /** Writes down how omp is started for a session, which somebody can then do in any terminal. */
  prepare(id: string, start: OmpStart): void {
    const { bin, env, bridge, dir } = this.own
    const lookups = this.own.lookups?.() ?? []
    const vars = { ...env, SPARKMAN_OMP_WINDOW: path.join(dir, `${id}.sock`), SPARKMAN_OMP_ASK: JSON.stringify(ASK_TOOL), ...(lookups.length > 0 ? { SPARKMAN_OMP_LOOKUPS: JSON.stringify(lookups) } : {}) }
    const args = ['-e', bridge, '--no-title', '--model', start.model, ...(start.effort ? ['--thinking', start.effort] : []), ...(start.resume ? ['--resume', start.resume] : ['--session-id', id])]
    const script = [
      '#!/bin/sh',
      '# Opens this session of SparkMan in a terminal. SparkMan writes this file.',
      `cd ${quoted(start.cwd)} || exit 1`,
      // nothing of the terminal's own environment: there can be keys of cloud providers in it
      `exec env -i ${TERMINAL.map((k) => `\${${k}:+"${k}=$${k}"}`).join(' ')} \\`,
      ...Object.entries(vars).filter(([k]) => !TERMINAL.includes(k)).map(([k, v]) => `  ${k}=${quoted(v)} \\`),
      `  ${[bin, ...args].map(quoted).join(' ')}`,
      '',
    ].join('\n')
    writeFileSync(path.join(dir, `${id}.sh`), script, { mode: 0o700 })
  }

  /** The line to omp in a window; it ends when omp does. */
  link(id: string): OmpTransport {
    const file = this.socket(id)
    const onFrame: ((f: OmpFrame) => void)[] = []
    const onEnd: ((r: string) => void)[] = []
    let ended = false
    const end = (reason: string) => {
      if (ended) return
      ended = true
      onEnd.forEach((fn) => fn(reason))
    }
    const s = connect(file)
    const lines = new Lines((line) => {
      try {
        const frame = JSON.parse(line) as OmpFrame
        onFrame.forEach((fn) => fn(frame))
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err
      }
    })
    s.on('data', (d: Buffer) => lines.push(d))
    s.on('error', (e: NodeJS.ErrnoException) => {
      // omp was ended by force: nobody is behind it any more
      if (e.code === 'ECONNREFUSED') rmSync(file, { force: true })
      end(e.message)
    })
    s.on('close', () => end('the window was closed'))
    return {
      send: (frame) => void (!ended && s.writable && s.write(`${JSON.stringify(frame)}\n`)),
      onFrame: (fn) => void onFrame.push(fn),
      onEnd: (fn) => void onEnd.push(fn),
      close: () => s.destroy(),
    }
  }

  /** Follows the windows that are there, now and from now on. */
  watch(everyMs = 2000): () => void {
    const look = () => {
      for (const id of this.ids()) this.follow(id).catch((err: unknown) => console.warn(`[omp] a window couldn’t be followed: ${err instanceof Error ? err.message : String(err)}`))
    }
    look()
    const timer = setInterval(look, everyMs)
    timer.unref()
    return () => clearInterval(timer)
  }
}
