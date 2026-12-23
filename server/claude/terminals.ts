import { execFile } from 'node:child_process'
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import type { ClaudeMode, EventEnvelope, SubagentInfo, TerminalSession, TmuxWindow } from '../../src/host-sessions/protocol.ts'
import { BusyError } from '../host-sessions/host-session.ts'
import type { ClaudeProfiles } from './profiles.ts'
import { TranscriptFeed } from './transcript.ts'

/** What this needs from the host; the simulator brings its own. */
export interface TerminalHost {
  /** is this still the process that wrote the session file (process ids are used again)? */
  alive(pid: number, startedAs: string | undefined): boolean
  /** ask a process to end */
  end(pid: number): void
  tmux(args: string[]): Promise<string>
}

/** The start time in clock ticks: field 22 of /proc/<pid>/stat, counted after the name, which may hold spaces. */
function startOf(pid: number): string | null {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return s.slice(s.lastIndexOf(')') + 2).split(' ')[19] ?? null
  } catch {
    return null
  }
}

export const HOST: TerminalHost = {
  alive: (pid, startedAs) => {
    const start = startOf(pid)
    return start !== null && (startedAs === undefined || start === startedAs)
  },
  end: (pid) => void process.kill(pid, 'SIGTERM'),
  tmux: (args) =>
    new Promise((resolve, reject) => {
      execFile('tmux', args, { timeout: 5000 }, (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout.trim())))
    }),
}

/** The file Claude Code keeps per running process in `<config folder>/sessions`. */
interface SessionFile {
  pid: number
  sessionId: string
  cwd: string
  startedAt?: number
  procStart?: string
  entrypoint?: string
  tmux?: string
  name?: string
  status?: string
  statusUpdatedAt?: number
  updatedAt?: number
}

interface Running extends SessionFile {
  profile: string
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const AGENT_ID = /^[\w-]{1,80}$/

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

const names = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** `SparkMan:@0.%0` */
function tmuxOf(text: string | undefined): TmuxWindow | undefined {
  const m = /^(.*):@\d+\.(%\d+)$/.exec(text ?? '')
  return m ? { session: m[1], pane: m[2] } : undefined
}

/** The last thing in a subagent's transcript: its answer, an interruption, or work still going on. */
function lastWord(file: string): 'answer' | 'interrupted' | 'work' {
  const fd = openSync(file, 'r')
  try {
    const { size } = fstatSync(fd)
    for (let want = 64 * 1024; ; want *= 8) {
      const buf = Buffer.alloc(Math.min(want, size))
      readSync(fd, buf, 0, buf.length, size - buf.length)
      const lines = buf.toString('utf8').split('\n')
      if (buf.length < size) lines.shift()
      for (const line of lines.reverse()) {
        if (!/"type":"(?:user|assistant)"/.test(line)) continue
        try {
          const d = JSON.parse(line) as { type?: string; message?: { stop_reason?: string; content?: unknown } }
          if (d.type !== 'user' && d.type !== 'assistant') continue
          if (d.type === 'assistant') return d.message?.stop_reason === 'end_turn' ? 'answer' : 'work'
          return JSON.stringify(d.message?.content ?? '').includes('[Request interrupted by user') ? 'interrupted' : 'work'
        } catch {
          // a line that is being written
        }
      }
      if (buf.length === size || want > 8 * 1024 * 1024) return 'work'
    }
  } finally {
    closeSync(fd)
  }
}

export interface TakenOver {
  id: string
  title: string
  profile: string
  cwd: string
  tmux?: TmuxWindow
  events: EventEnvelope[]
}

export interface TerminalsOptions {
  profiles: ClaudeProfiles
  host?: TerminalHost
  /** a session has left its terminal: go on with it here */
  onTaken: (session: TakenOver) => void
  pollMs?: number
}

/** The Claude Code sessions people run in terminals on this host, and what every session has said, from its transcript. */
export class Terminals {
  private readonly opts: TerminalsOptions
  private readonly host: TerminalHost
  private readonly folders = new Map<string, string>()
  private readonly feeds = new Map<string, TranscriptFeed>()
  private readonly agents = new Map<string, { stamp: string; info: Omit<SubagentInfo, 'state'>; finished: boolean; last: ReturnType<typeof lastWord> }>()
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly moving = new Set<string>()

  constructor(opts: TerminalsOptions) {
    this.opts = opts
    this.host = opts.host ?? HOST
  }

  private running(): Running[] {
    const out = new Map<string, Running>()
    for (const { name, dir } of this.opts.profiles.folders()) {
      for (const f of names(path.join(dir, 'sessions'))) {
        if (!f.endsWith('.json')) continue
        const s = readJson<SessionFile>(path.join(dir, 'sessions', f))
        // Claude Code started by a program (this one, for one) keeps such a file too, with the program's own tmux window
        if (!s || s.entrypoint !== 'cli' || !UUID.test(s.sessionId) || !Number.isInteger(s.pid) || !this.host.alive(s.pid, s.procStart)) continue
        const known = out.get(s.sessionId)
        if (!known || (known.startedAt ?? 0) < (s.startedAt ?? 0)) out.set(s.sessionId, { ...s, profile: name })
      }
    }
    return [...out.values()]
  }

  private toSession(s: Running): TerminalSession {
    const tmux = tmuxOf(s.tmux)
    return {
      id: s.sessionId,
      title: s.name?.trim() || path.basename(s.cwd) || s.cwd,
      profile: s.profile,
      cwd: s.cwd,
      ...(tmux ? { tmux } : {}),
      state: s.status === 'busy' ? 'working' : s.status === 'shell' ? 'background' : 'idle',
      since: s.statusUpdatedAt ?? s.updatedAt ?? s.startedAt ?? 0,
      subagents: this.subagents(s.sessionId, s.startedAt ?? 0).filter((a) => a.state === 'running').length,
      taking: this.waiting.has(s.sessionId),
    }
  }

  list(): TerminalSession[] {
    return this.running()
      .map((s) => this.toSession(s))
      .sort((a, b) => a.title.localeCompare(b.title))
  }

  /** When the process of a session in a terminal started; null when no terminal has it. */
  startedAt(id: string): number | null {
    const s = this.running().find((r) => r.sessionId === id)
    return s ? (s.startedAt ?? 0) : null
  }

  /** `<history>/<project>/<session>`, without the ending; null when there is no such transcript. */
  private transcript(id: string): string | null {
    if (!UUID.test(id)) return null
    const known = this.folders.get(id)
    if (known && existsSync(`${known}.jsonl`)) return known
    for (const history of new Set(this.opts.profiles.list().map((p) => p.history))) {
      for (const project of names(history)) {
        const base = path.join(history, project, id)
        if (!existsSync(`${base}.jsonl`)) continue
        this.folders.set(id, base)
        return base
      }
    }
    return null
  }

  /** The conversation of a session, or of one of its subagents. */
  feed(id: string, agent?: string): TranscriptFeed | null {
    const base = this.transcript(id)
    if (!base || (agent !== undefined && !AGENT_ID.test(agent))) return null
    const file = agent === undefined ? `${base}.jsonl` : path.join(base, 'subagents', `agent-${agent}.jsonl`)
    const known = this.feeds.get(file)
    if (known) return known
    if (!existsSync(file)) return null
    // they hold what they have read: keep the ones somebody looks at, and the last few
    for (const [key, f] of this.feeds) if (this.feeds.size >= 8 && !f.watched) this.feeds.delete(key)
    const feed = new TranscriptFeed(file, { agent: agent !== undefined, ...(this.opts.pollMs ? { pollMs: this.opts.pollMs } : {}) })
    this.feeds.set(file, feed)
    return feed
  }

  /** A session's subagents, the latest first. `since`: when the session's process started; null when it has none. */
  subagents(id: string, since: number | null): SubagentInfo[] {
    const base = this.transcript(id)
    if (!base) return []
    const dir = path.join(base, 'subagents')
    const out: SubagentInfo[] = []
    for (const f of names(dir)) {
      if (!f.startsWith('agent-') || !f.endsWith('.meta.json')) continue
      const agent = f.slice('agent-'.length, -'.meta.json'.length)
      const file = path.join(dir, `agent-${agent}.jsonl`)
      try {
        const [meta, log] = [statSync(path.join(dir, f)), statSync(file)]
        const stamp = `${meta.mtimeMs}:${log.mtimeMs}:${log.size}`
        let known = this.agents.get(file)
        if (known?.stamp !== stamp) {
          const m = readJson<{ agentType?: string; description?: string; toolUseId?: string; model?: string; finished?: boolean }>(path.join(dir, f)) ?? {}
          known = {
            stamp,
            info: {
              id: agent,
              name: m.description?.trim() || agent,
              type: m.agentType ?? 'subagent',
              ...(m.model && m.model !== 'inherit' ? { model: m.model } : {}),
              startedAt: Math.round(log.birthtimeMs || meta.birthtimeMs),
              lastAt: Math.round(log.mtimeMs),
              ...(m.toolUseId ? { toolUseId: m.toolUseId } : {}),
            },
            finished: m.finished === true,
            last: m.finished === true ? 'answer' : lastWord(file),
          }
          this.agents.set(file, known)
        }
        // only the ones that run in the background are marked as finished; the others end with their answer
        const done = known.finished || known.last === 'answer'
        const running = !done && known.last !== 'interrupted' && since !== null && log.mtimeMs >= since
        out.push({ ...known.info, state: done ? 'done' : running ? 'running' : 'stopped' })
      } catch {
        // written a moment from now, or gone
      }
    }
    return out.sort((a, b) => b.startedAt - a.startedAt)
  }

  /** Move a session here: now, or as soon as Claude and its subagents are done. */
  async take(id: string, wait: boolean): Promise<void> {
    const s = this.running().find((r) => r.sessionId === id)
    if (!s) throw new BusyError('That session isn’t running in a terminal any more.')
    if (this.moving.has(id)) throw new BusyError('It is already being taken over.')
    if (!wait || this.isDone(s)) {
      this.cancel(id)
      return this.move(s)
    }
    this.cancel(id)
    this.waitFor(id)
  }

  cancel(id: string): void {
    clearTimeout(this.waiting.get(id))
    this.waiting.delete(id)
  }

  close(): void {
    for (const id of [...this.waiting.keys()]) this.cancel(id)
  }

  private isDone(s: Running): boolean {
    return s.status !== 'busy' && s.status !== 'shell' && !this.subagents(s.sessionId, s.startedAt ?? 0).some((a) => a.state === 'running')
  }

  private waitFor(id: string): void {
    const timer = setTimeout(() => {
      const s = this.running().find((r) => r.sessionId === id)
      // ended by itself, or by the person at the terminal
      if (!s) return this.cancel(id)
      if (!this.isDone(s)) return this.waitFor(id)
      this.cancel(id)
      this.move(s).catch((err: unknown) => console.warn(`[claude ${id}] could not be taken over: ${err instanceof Error ? err.message : String(err)}`))
    }, this.opts.pollMs ?? 1000)
    timer.unref?.()
    this.waiting.set(id, timer)
  }

  /** Two processes must never write one conversation: this one starts only after the one in the terminal is gone. */
  private async move(s: Running): Promise<void> {
    this.moving.add(s.sessionId)
    try {
      if (!this.transcript(s.sessionId)) throw new BusyError('It has no conversation yet. Start a new session here instead.')
      this.host.end(s.pid)
      for (let i = 0; this.host.alive(s.pid, s.procStart); i++) {
        if (i >= 100) throw new Error('Claude Code in the terminal didn’t end within 10 seconds. It is still there.')
        await new Promise((r) => setTimeout(r, 100))
      }
      const { id, title, profile, cwd, tmux } = this.toSession(s)
      this.opts.onTaken({ id, title, profile, cwd, ...(tmux ? { tmux } : {}), events: (await this.feed(id)?.all()) ?? [] })
    } finally {
      this.moving.delete(s.sessionId)
    }
  }

  /**
   * Start a session in tmux: in the window it came from when that waits at a prompt in the right folder, else in a new
   * one. Claude Code only finds a conversation from the folder it was started in.
   */
  async start(s: { id: string; title: string; profile: string; cwd: string; mode: ClaudeMode; tmux?: TmuxWindow }): Promise<TmuxWindow> {
    if (!UUID.test(s.id)) throw new Error('Not a Claude Code session')
    const command = `${this.command(s.profile)} --resume ${s.id}${s.mode === 'default' ? '' : ` --permission-mode ${s.mode}`}`
    let to: TmuxWindow | null = null
    if (s.tmux) {
      const [name, program, folder] = (await this.host.tmux(['display-message', '-p', '-t', s.tmux.pane, '#{session_name}\n#{pane_current_command}\n#{pane_current_path}']).catch(() => '')).split('\n')
      if (name && /^-?(?:bash|zsh|fish|sh|dash)$/.test(program ?? '') && folder === s.cwd) to = { session: name, pane: s.tmux.pane }
    }
    if (!to) {
      // started from here, tmux itself would end with this service: only use one that is there already
      const taken = new Set((await this.host.tmux(['list-sessions', '-F', '#{session_name}']).catch(() => '')).split('\n').filter(Boolean))
      if (taken.size === 0) throw new BusyError('tmux isn’t running on this host. Start it, or start the session yourself with the command below.')
      const base = (s.tmux?.session ?? s.title).replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'claude'
      let name = base
      for (let n = 2; taken.has(name); n++) name = `${base}-${n}`
      const pane = await this.host.tmux(['new-session', '-d', '-P', '-F', '#{pane_id}', '-s', name, '-c', s.cwd])
      to = { session: name, pane }
    }
    // clears a half-typed line first
    await this.host.tmux(['send-keys', '-t', to.pane, 'C-u'])
    await this.host.tmux(['send-keys', '-t', to.pane, '-l', command])
    await this.host.tmux(['send-keys', '-t', to.pane, 'Enter'])
    for (let i = 0; this.startedAt(s.id) === null; i++) {
      if (i >= 150) throw new Error(`Claude Code didn’t start in tmux ${to.session} within 15 seconds. Look there for what it says.`)
      await new Promise((r) => setTimeout(r, 100))
    }
    return to
  }

  /** How a shell starts Claude Code as a profile. */
  command(profile: string): string {
    const dir = this.opts.profiles.folders().find((p) => p.name === profile)
    if (!dir) throw new Error(`The profile “${profile}” isn’t signed in on this host any more.`)
    return dir.plain ? 'claude' : `CLAUDE_CONFIG_DIR='${dir.dir.replaceAll("'", `'\\''`)}' claude`
  }
}
