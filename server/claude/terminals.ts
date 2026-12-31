import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, statSync, utimesSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { EFFORTS, isClaudeMode, type ClaudeMode, type Effort, type EventEnvelope, type StartInTmuxBody, type SubagentInfo, type TakenBack, type TerminalScreen, type TerminalSession, type TmuxWindow } from '../../src/host-sessions/protocol.ts'
import { splitFiles } from '../host-sessions/files.ts'
import { BusyError } from '../host-sessions/host-session.ts'
import type { Log } from './blocked.ts'
import type { ShellRuns } from '../host-sessions/shell.ts'
import type { SessionStore } from '../host-sessions/store.ts'
import { newWindow, runTmux, SHELL, type Tmux } from '../host-sessions/tmux.ts'
import { NotOfferedError, Pane, type PaneScreen } from './pane.ts'
import { byCall, readPicture } from './pictures.ts'
import type { ClaudeProfiles } from './profiles.ts'
import { keptOptions, modelBy, modelIn } from './start-options.ts'
import { TranscriptFeed } from './transcript.ts'

/** What this needs from the host; the simulator brings its own. */
export interface TerminalHost {
  /** is this still the process that wrote the session file (process ids are used again)? */
  alive(pid: number, startedAs: string): boolean
  /** what tells a process from a later one with the same number */
  started(pid: number): string | null
  /** the config folder a process was started with; undefined when that can't be read */
  configDir(pid: number): string | null | undefined
  /** what a process was started with, its own name first */
  args(pid: number): string[]
  /** ask a process to end */
  end(pid: number): void
  /** does this terminal device hand its keys to this process: not to a shell it was suspended to, or to another program */
  inFront(pid: number, tty: string): boolean
  /** the process that runs this command for it, and the file it prints to */
  shell(pid: number, command: string): { pid: number; file: string } | null
  tmux: Tmux
}

const letters = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '')

/** /proc/<pid>/stat from its third field on; the second is a name, which may hold spaces. */
function statOf(pid: number): string[] {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return s.slice(s.lastIndexOf(')') + 2).split(' ')
  } catch {
    return []
  }
}

/** The start time in clock ticks: field 22. */
const startOf = (pid: number): string | null => statOf(pid)[19] ?? null

export const HOST: TerminalHost = {
  alive: (pid, startedAs) => startOf(pid) === startedAs,
  started: startOf,
  configDir: (pid) => {
    try {
      const set = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((v) => v.startsWith('CLAUDE_CONFIG_DIR='))
      return set?.slice('CLAUDE_CONFIG_DIR='.length) || null
    } catch {
      return undefined
    }
  },
  args: (pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, -1)
    } catch {
      return []
    }
  },
  end: (pid) => void process.kill(pid, 'SIGTERM'),
  inFront: (pid, tty) => {
    // its process group, and the one that has the terminal
    const [, , group, , , front] = statOf(pid)
    try {
      return group !== undefined && group === front && readlinkSync(`/proc/${pid}/fd/0`) === tty
    } catch {
      return false
    }
  },
  shell: (pid, command) => {
    try {
      const wanted = letters(command)
      for (const child of readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(' ').filter(Boolean).reverse()) {
        // Claude Code hands it to a shell among other things, in quotes
        if (!letters(readFileSync(`/proc/${child}/cmdline`, 'utf8')).includes(wanted)) continue
        const file = readlinkSync(`/proc/${child}/fd/1`)
        if (/\/tasks\/[\w-]+\.output$/.test(file)) return { pid: Number(child), file }
      }
    } catch {
      // it has just ended
    }
    return null
  },
  tmux: runTmux,
}

/** The file Claude Code keeps per running process in `<config folder>/sessions`. */
interface SessionFile {
  pid: number
  sessionId: string
  cwd: string
  startedAt?: number
  procStart: string
  entrypoint?: string
  /** `interactive`, or something that runs by itself in the background */
  kind?: string
  tmux?: string
  name?: string
  /** of the Claude Code that runs */
  version?: string
  /** `idle`, `busy`, `waiting` (for an answer of the person), `shell` (only a background command runs) */
  status?: string
  statusUpdatedAt?: number
  updatedAt?: number
}

interface Running extends SessionFile {
  profile: string
}

/** in a terminal, with somebody at it */
const isPersons = (s: SessionFile): boolean => (s.kind ?? 'interactive') === 'interactive'

const titleOf = (s: SessionFile): string => s.name?.trim() || path.basename(s.cwd) || s.cwd

const stateOf = (s: SessionFile): Pick<TerminalSession, 'state' | 'since'> => ({
  state: s.status === 'busy' ? 'working' : s.status === 'shell' ? 'background' : s.status === 'waiting' ? 'waiting' : 'idle',
  since: s.statusUpdatedAt ?? s.updatedAt ?? s.startedAt ?? 0,
})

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

const realpathOr = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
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
          const d = JSON.parse(line) as { type?: string; isApiErrorMessage?: boolean; message?: { stop_reason?: string; content?: unknown } }
          if (d.type !== 'user' && d.type !== 'assistant') continue
          // an error it couldn't get past is the last thing it says
          if (d.isApiErrorMessage) return 'interrupted'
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
  /** it had ended before */
  past?: boolean
  events: EventEnvelope[]
}

export interface TerminalsOptions {
  profiles: ClaudeProfiles
  host?: TerminalHost
  /** a session is about to leave its terminal: from here on it must be found here, whatever happens on the way */
  onTaking: (session: Omit<TakenOver, 'events'>) => void
  /** it has left its terminal: go on with it here */
  onTaken: (session: TakenOver) => void
  /** one that was sent to tmux runs there, or never will */
  onStarted: (id: string) => void
  /** how often to look for something new while somebody watches */
  pollMs?: number
  /** the pause between two looks at a window that is being typed into */
  tickMs?: number
  /** how often to look, 0.1 s apart, whether a process has ended or started */
  endTries?: number
  startTries?: number
  /** how long a shell may take to run a new session's command */
  launchMs?: number
  upMs?: number
}

/** a dialog of Claude Code's, with answers to pick or something to write */
const asks = (s: PaneScreen): boolean => !s.ready && (s.options.length > 0 || s.field !== undefined)

const toScreen = ({ ready, id, lines, options, asked, field, link, mode, title, tabs, detail, more, acts }: PaneScreen): TerminalScreen => ({ ready, id, lines, options, ...(asked === undefined ? {} : { asked }), ...(field === undefined ? {} : { field }), ...(link ? { link } : {}), ...(mode ? { mode } : {}), ...(title ? { title } : {}), ...(tabs ? { tabs } : {}), ...(detail ? { detail } : {}), ...(more ? { more } : {}), ...(acts ? { acts } : {}) })

const startingIn = (session: string) => `Claude Code is starting in tmux ${session}.`

/** Always said: without it, the mode is the one in the person's own settings, which can ask less than the one picked here. */
const modeFlag = (mode: ClaudeMode) => `--permission-mode ${mode === 'default' ? 'manual' : mode}`

/** a shell can take a moment to run what was typed; after that, one that waits at its prompt again means that nothing runs */
const LAUNCH_MS = 6000
/** and how long a message waits for that */
const UP_MS = 15_000
const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

/** A new session in tmux, until Claude Code is up. */
interface Opening {
  title: string
  profile: string
  cwd: string
  to: TmuxWindow
  at: number
  since: number
  /** its window asks something */
  asks: boolean
}

/** a word a shell takes as it is, or in quotes */
const plain = (s: string) => (/^[\w./:@=,-]+$/.test(s) ? s : quoted(s))

/** What somebody had begun to write must not get lost with a window. */
const withDraft = (err: unknown, draft: string): Error => {
  const why = err instanceof Error ? err.message : String(err)
  return new BusyError(draft ? `${why} This stood in its message box: ${draft}` : why)
}

const stillStarting = (to: TmuxWindow) => `Claude Code hasn’t started in tmux ${to.session} yet. It may be asking you something there.`

/** The Claude Code sessions people run in terminals on this host, and what every session has said, from its transcript. */
export class Terminals {
  private readonly opts: TerminalsOptions
  private readonly host: TerminalHost
  /** permission modes that turned out not to be offered in a session's window */
  private readonly lacks = new Map<string, ClaudeMode[]>()
  private readonly folders = new Map<string, string>()
  private readonly feeds = new Map<string, TranscriptFeed>()
  private readonly agents = new Map<string, { stamp: string; info: Omit<SubagentInfo, 'state'>; finished: boolean; last: ReturnType<typeof lastWord> }>()
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>()
  /** by process: those that ran at the last look */
  private seen = new Map<number, Running>()
  /** on their way here */
  private readonly moving = new Map<string, Running>()
  /** of those, the ones that only close to be opened again in the same window */
  private readonly reopening = new Set<string>()
  /** what is being typed into a window: one thing at a time */
  private readonly typing = new Map<string, Promise<unknown>>()
  /** on their way to tmux; `late`: nothing has shown up there in time, but it may still */
  private readonly starting = new Map<string, { to?: TmuxWindow; late: boolean }>()
  /** begun here, and not up yet */
  private readonly opening = new Map<string, Opening>()
  private readonly watchers = new Set<(sessions: TerminalSession[]) => void>()
  private look: ReturnType<typeof setInterval> | null = null

  constructor(opts: TerminalsOptions) {
    this.opts = opts
    this.host = opts.host ?? HOST
  }

  private running(): Running[] {
    const now = new Map<number, Running>()
    const folders = this.opts.profiles.folders().map((f) => ({ ...f, sessions: realpathOr(path.join(f.dir, 'sessions')) }))
    for (const { name, dir, sessions } of folders) {
      const sharing = folders.filter((f) => f.sessions === sessions)
      for (const f of names(path.join(dir, 'sessions'))) {
        if (!f.endsWith('.json')) continue
        const s = readJson<Partial<SessionFile>>(path.join(dir, 'sessions', f)) as SessionFile | null
        // Claude Code started by a program (this one, for one) keeps such a file too, with the program's own tmux window
        if (!s || s.entrypoint !== 'cli' || !UUID.test(s.sessionId) || !Number.isInteger(s.pid) || typeof s.procStart !== 'string' || !this.host.alive(s.pid, s.procStart)) continue
        now.set(s.pid, { ...s, profile: sharing.length > 1 ? this.profileOf(s.pid, sharing, name) : name })
      }
    }
    // a process removes its file a moment before it ends: until then it can still write
    for (const [pid, s] of this.seen) if (!now.has(pid) && this.host.alive(pid, s.procStart)) now.set(pid, s)
    this.seen = now
    const out = new Map(this.moving)
    for (const s of now.values()) if ((out.get(s.sessionId)?.startedAt ?? 0) <= (s.startedAt ?? 0)) out.set(s.sessionId, s)
    // here at last: from now on its process says whether a terminal has it
    for (const id of [...this.starting.keys()]) if (out.has(id)) this.arrived(id)
    for (const id of [...this.opening.keys()]) if (out.has(id)) this.opening.delete(id)
    return [...out.values()]
  }

  /** Logins that keep their session files in one folder: the process knows which one it runs as. */
  private profileOf(pid: number, folders: { name: string; dir: string; plain: boolean }[], otherwise: string): string {
    const dir = this.host.configDir(pid)
    if (dir === undefined) return otherwise
    return folders.find((f) => (dir === null ? f.plain : realpathOr(f.dir) === realpathOr(dir)))?.name ?? otherwise
  }

  private toSession(s: Running): TerminalSession {
    const tmux = tmuxOf(s.tmux)
    return {
      id: s.sessionId,
      title: titleOf(s),
      profile: s.profile,
      cwd: s.cwd,
      ...(tmux ? { tmux } : {}),
      ...stateOf(s),
      subagents: this.subagents(s.sessionId, s.startedAt ?? 0).filter((a) => a.state === 'running').length,
      taking: this.waiting.has(s.sessionId) || (this.moving.has(s.sessionId) && !this.reopening.has(s.sessionId)),
      ...(s.version ? { version: s.version } : {}),
    }
  }

  /** Is there a conversation by this name in a history on this host? */
  knows(id: string): boolean {
    return this.transcript(id) !== null
  }

  /** Every session a process on this host has open, also those that aren't in a terminal. */
  open(): Set<string> {
    const running = this.running().map((s) => s.sessionId)
    return new Set([...running, ...this.opening.keys()])
  }

  list(): TerminalSession[] {
    // first: it says which ones are up by now
    const running = this.running().filter(isPersons).map((s) => this.toSession(s))
    const opening = [...this.opening].map(([id, o]): TerminalSession => ({ id, title: o.title, profile: o.profile, cwd: o.cwd, tmux: o.to, state: o.asks ? 'waiting' : 'working', since: o.since, subagents: 0, taking: false, starting: true }))
    return [...running, ...opening]
      .sort((a, b) => a.title.localeCompare(b.title))
  }

  /** What the sessions in `list()` are doing, without a look at their subagents: cheap enough to ask all the time. */
  states(): Array<Pick<TerminalSession, 'id' | 'title' | 'state' | 'since'> & { startedAt: number }> {
    return this.running()
      .filter(isPersons)
      .map((s) => ({ id: s.sessionId, title: titleOf(s), ...stateOf(s), startedAt: s.startedAt ?? 0 }))
  }

  /** Where a conversation is written down; null when nothing has been said in it. */
  transcriptFile(id: string): string | null {
    const base = this.transcript(id)
    return base && `${base}.jsonl`
  }

  /** Tells about every change in `list()`, soon after it happens; returns how to stop that. */
  watch(fn: (sessions: TerminalSession[]) => void): () => void {
    this.watchers.add(fn)
    if (!this.look) {
      let last = JSON.stringify(this.list())
      this.look = setInterval(() => {
        const now = this.list()
        const text = JSON.stringify(now)
        if (text === last) return
        last = text
        for (const f of this.watchers) f(now)
      }, this.opts.pollMs ?? 250)
      this.look.unref()
    }
    return () => {
      this.watchers.delete(fn)
      if (this.watchers.size > 0 || !this.look) return
      clearInterval(this.look)
      this.look = null
    }
  }

  /** When the process of a session in a terminal started; null when no terminal has it. */
  startedAt(id: string): number | null {
    const s = this.running().find((r) => r.sessionId === id)
    return s ? (s.startedAt ?? 0) : null
  }

  /** Why nothing here may touch a session right now; null when it may. */
  holds(id: string): string | null {
    const s = this.running().find((r) => r.sessionId === id)
    if (s) return isPersons(s) ? 'This session is open in a terminal. Take it over to go on with it here.' : 'This session runs in the background on this host. It can go on here once that has ended.'
    const opening = this.opening.get(id)
    if (opening) return startingIn(opening.to.session)
    const start = this.starting.get(id)
    if (!start) return null
    return start.late && start.to ? stillStarting(start.to) : 'This session is on its way to tmux.'
  }

  /** A start that took too long is over once its window waits at a prompt again, is gone, or has another session in it. */
  async settle(id: string): Promise<void> {
    const start = this.starting.get(id)
    if (!start?.late || !start.to) return
    const { pane } = start.to
    if (this.running().some((r) => r.sessionId !== id && tmuxOf(r.tmux)?.pane === pane) || (await this.atPrompt(pane))) this.arrived(id)
  }

  /** A start that was going on when this program ended last: the window may still be asking something. */
  expect(id: string, to: TmuxWindow): void {
    this.starting.set(id, { to, late: true })
  }

  private arrived(id: string): void {
    if (this.starting.delete(id)) this.opts.onStarted(id)
  }

  private async atPrompt(pane: string): Promise<boolean> {
    const program = await this.host.tmux(['display-message', '-p', '-t', pane, '#{pane_current_command}']).catch(() => '')
    return program === '' || SHELL.test(program)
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
    if (agent !== undefined && !AGENT_ID.test(agent)) return null
    if (!base) {
      // one that was just started has said nothing yet: its transcript comes with the first message
      if (agent !== undefined || (this.startedAt(id) === null && !this.opening.has(id))) return null
      return this.feedOf(id, () => {
        const found = this.transcript(id)
        return found && `${found}.jsonl`
      })
    }
    const file = agent === undefined ? `${base}.jsonl` : path.join(base, 'subagents', `agent-${agent}.jsonl`)
    return this.feeds.has(file) || existsSync(file) ? this.feedOf(file, file, agent !== undefined) : null
  }

  /** A picture in a session's transcript, or in that of one of its subagents; null when there is none by that name. The chat can know of one a moment before Claude Code has written it down. */
  async picture(id: string, name: string, agent?: string): Promise<{ type: string; data: Buffer } | null> {
    const base = this.transcript(id)
    if (!base || (agent !== undefined && !AGENT_ID.test(agent))) return null
    const file = agent === undefined ? `${base}.jsonl` : path.join(base, 'subagents', `agent-${agent}.jsonl`)
    for (const wait of [150, 300, 600, 1200, 0]) {
      const picture = await readPicture(file, name).catch(() => null)
      if (picture || !wait || !byCall(name)) return picture
      await new Promise((r) => setTimeout(r, wait))
    }
    return null
  }

  private feedOf(key: string, file: string | (() => string | null), agent = false): TranscriptFeed {
    const known = this.feeds.get(key)
    if (known) return known
    // they hold what they have read: keep the ones somebody looks at, and the last few
    for (const [k, f] of this.feeds) if (this.feeds.size >= 8 && !f.watched) this.feeds.delete(k)
    const feed = new TranscriptFeed(file, { agent, ...(this.opts.pollMs ? { pollMs: this.opts.pollMs } : {}) })
    this.feeds.set(key, feed)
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

  /** Runs `fn` with the window of a session in tmux, after whatever is still being typed into it. */
  private inWindow<T>(id: string, fn: (pane: Pane) => Promise<T>): Promise<T> {
    const run = async () => {
      const s = this.running().find((r) => r.sessionId === id)
      const o = this.opening.get(id)
      if (!s && o) {
        const pane = new Pane(this.host.tmux, o.to.pane, `tmux ${o.to.session}`, { tickMs: this.opts.tickMs })
        // until Claude Code asks something, the window has a shell in it, or nothing yet
        if ((await this.atPrompt(o.to.pane)) || !asks(await pane.screen())) throw new BusyError(startingIn(o.to.session))
        return fn(pane)
      }
      if (!s) throw new BusyError('That session isn’t running in a terminal any more.')
      const tmux = tmuxOf(s.tmux)
      if (!tmux || !isPersons(s)) throw new BusyError('That session doesn’t run in tmux, so nothing can be written into it from here.')
      if (this.moving.has(id)) throw new BusyError('It is being taken over.')
      const name = `tmux ${tmux.session}`
      const [tty = '', scrolled] = (await this.host.tmux(['display-message', '-p', '-t', tmux.pane, '#{pane_tty}\n#{pane_in_mode}']).catch(() => '')).split('\n')
      // what is typed would go to whatever is in front there
      if (!this.host.inFront(s.pid, tty)) throw new BusyError(`Claude Code isn’t in front in ${name}: it was suspended, or another program runs there.`)
      return fn(new Pane(this.host.tmux, tmux.pane, name, { scrolled: scrolled === '1', tickMs: this.opts.tickMs }))
    }
    const turn = (this.typing.get(id) ?? Promise.resolve()).then(run, run)
    this.typing.set(id, turn)
    void turn.catch(() => undefined).then(() => this.typing.get(id) === turn && this.typing.delete(id))
    return turn
  }

  /** What the window of a session in tmux shows: its message box, or a question. */
  async screen(id: string): Promise<TerminalScreen> {
    try {
      const lacks = this.lacks.get(id)
      return { ...(await this.inWindow(id, async (pane) => toScreen(await pane.screen()))), ...(lacks ? { lacks } : {}) }
    } catch (err) {
      if (err instanceof BusyError) return { ready: false, id: '', lines: [], options: [], blocked: err.message }
      throw err
    }
  }

  /** What its window shows, for a message that is about to go there: one that is starting gets the time to be up, or to ask something. */
  async up(id: string): Promise<TerminalScreen> {
    const starting = this.opening.has(id)
    const until = Date.now() + (this.opts.upMs ?? UP_MS)
    for (;;) {
      const now = await this.screen(id)
      const there = this.opening.has(id) || this.running().some((r) => r.sessionId === id)
      if (!starting || now.ready || now.options.length > 0 || !there || Date.now() > until) return now
      await new Promise((r) => setTimeout(r, this.opts.pollMs ?? 250))
    }
  }

  /** Types a message into the window of a session in tmux; it stays there, and Claude Code goes on in it. */
  send(id: string, text: string, pictures: string[]): Promise<void> {
    return this.inWindow(id, (pane) => pane.send(text, pictures))
  }

  /** Runs a command in the window of a session in tmux, in Claude Code's own shell mode; one at work gets to it when it is done. */
  async shell(id: string, command: string): Promise<Parameters<ShellRuns['follow']>[2]> {
    const pid = this.running().find((r) => r.sessionId === id)?.pid
    await this.inWindow(id, (pane) => pane.shell(command))
    const from = Date.now()
    let idle = from
    return {
      find: () => {
        const its = pid === undefined ? null : this.host.shell(pid, command)
        const as = its && this.host.started(its.pid)
        return its && { file: its.file, running: () => this.host.alive(its.pid, as ?? '') }
      },
      // for as long as Claude is at something else, and a moment longer
      on: () => {
        const now = Date.now()
        if (this.running().find((r) => r.sessionId === id)?.status === 'busy') idle = now
        return now - idle < 3000 && now - from < 60 * 60_000
      },
      stop: () => this.inWindow(id, (pane) => pane.stop(command)),
    }
  }

  /** The transcripts of a session and of its subagents, those that were written to today. */
  logs(id: string): Log[] {
    const base = this.transcript(id)
    if (!base) return []
    const dir = path.join(base, 'subagents')
    const own = names(dir).flatMap((f): Log[] => {
      const agent = /^agent-(.+)\.jsonl$/.exec(f)?.[1]
      if (!agent) return []
      const file = path.join(dir, f)
      try {
        if (Date.now() - statSync(file).mtimeMs > 24 * 3600_000) return []
      } catch {
        return []
      }
      return [{ file, agent: this.agents.get(file)?.info.name ?? readJson<{ description?: string }>(path.join(dir, `agent-${agent}.meta.json`))?.description?.trim() ?? agent }]
    })
    return [{ file: `${base}.jsonl` }, ...own]
  }

  /** Allows a command that auto mode refused to be tried again, right away. False when Claude Code doesn't list it. */
  retry(id: string, command: string): Promise<boolean> {
    return this.inWindow(id, (pane) => pane.retry(command))
  }

  /** Takes back what waits in the window until Claude gets to it, so that it can be written anew. */
  takeBack(id: string): Promise<TakenBack> {
    return this.inWindow(id, async (pane) => {
      const feed = this.feed(id)
      await feed?.all()
      const { waiting, takenBack } = feed?.queue ?? { waiting: [], takenBack: 0 }
      if (waiting.length === 0) throw new BusyError('Claude has already read it.')
      // the picture itself is only in there
      if (waiting.some((w) => /\[Image #\d+\]/.test(w))) throw new BusyError(`A picture is part of it, which only the window itself can give back: press the up arrow in ${pane.name}.`)
      const came = async () => {
        await feed!.all()
        return feed!.queue.takenBack > takenBack
      }
      if (!(await pane.takeBack(came))) throw new BusyError('Claude has already read it.')
      const back = waiting.map((w) => splitFiles(w))
      return { text: back.flatMap((m) => m.text || []).join('\n\n'), files: back.flatMap((m) => m.files.map((f) => f.name)) }
    })
  }

  /** Answers what the window shows, if it still shows what `screen` names. */
  answer(id: string, screen: string, key: string, words?: string): Promise<TerminalScreen> {
    const { session } = this.opening.get(id)?.to ?? {}
    return this.inWindow(id, async (pane) => {
      const now = await pane.answer(screen, key, words)
      // what comes after the question of one that is starting isn't a question: a shell, or Claude Code drawing its first screen
      return session !== undefined && !asks(now) ? { ready: false, id: '', lines: [], options: [], blocked: startingIn(session) } : toScreen(now)
    })
  }

  /** Another model or effort for a session in tmux, from Claude's next answer on; new sessions aren't affected. */
  async pick(id: string, want: { model?: string; effort?: Effort }): Promise<void> {
    const got = await this.inWindow(id, (pane) => pane.pick(want))
    // another model can have others
    if (want.model) this.lacks.delete(id)
    const feed = this.feed(id)
    await feed?.all()
    feed?.picked(got)
  }

  /** Another permission mode for a session in tmux, from now on; says what the window shows then. */
  async setMode(id: string, mode: ClaudeMode): Promise<TerminalScreen> {
    try {
      return toScreen(await this.inWindow(id, (pane) => pane.setMode(mode)))
    } catch (err) {
      if (err instanceof NotOfferedError) this.lacks.set(id, [...new Set([...(this.lacks.get(id) ?? []), mode])])
      throw err
    }
  }

  /** Gives a session another name, as `/rename` does: that itself in a tmux window, what it writes down for one that isn't running. */
  async rename(id: string, title: string): Promise<void> {
    if (this.running().some((r) => r.sessionId === id)) {
      const window = await this.inWindow(id, async (pane) => {
        await pane.send(`/rename ${title}`, [])
        return pane.name
      })
      for (let i = 0; i < 60; i++) {
        if (this.running().some((r) => r.sessionId === id && r.name?.trim() === title)) return
        await new Promise((r) => setTimeout(r, this.opts.tickMs ?? 50))
      }
      throw new BusyError(`${window} didn’t take the name. Look there before you try again.`)
    }
    const file = this.transcriptFile(id)
    if (!file) return
    const { atime, mtime } = statSync(file)
    appendFileSync(file, `${JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: id })}\n`)
    // nothing was said in it: it stays where it is in every list
    utimesSync(file, atime, mtime)
  }

  /** Stops what Claude is doing in the window, as Escape does there. */
  stop(id: string): Promise<void> {
    return this.inWindow(id, (pane) => pane.stop())
  }

  /** Move a session here: now, or as soon as Claude and its subagents are done. */
  async take(id: string, wait: boolean): Promise<void> {
    const s = this.running().find((r) => r.sessionId === id)
    if (!s) throw new BusyError('That session isn’t running in a terminal any more.')
    if (!isPersons(s)) throw new BusyError('That session runs in the background, not in a terminal.')
    if (this.moving.has(id)) throw new BusyError('It is already being taken over.')
    if (!wait || this.isDone(s)) {
      this.cancel(id)
      return this.move(s)
    }
    this.cancel(id)
    this.waitFor(s)
  }

  cancel(id: string): void {
    clearTimeout(this.waiting.get(id))
    this.waiting.delete(id)
  }

  close(): void {
    this.opening.clear()
    if (this.look) clearInterval(this.look)
    for (const id of [...this.waiting.keys()]) this.cancel(id)
  }

  private isDone(s: Running): boolean {
    // it also waits for an answer in the middle of a turn: that isn't done
    return (s.status ?? 'idle') === 'idle' && !this.subagents(s.sessionId, s.startedAt ?? 0).some((a) => a.state === 'running')
  }

  private waitFor(last: Running): void {
    const id = last.sessionId
    const timer = setTimeout(() => {
      const s = this.running().find((r) => r.sessionId === id)
      if (s && !this.isDone(s)) return this.waitFor(s)
      this.cancel(id)
      // its process went on with another conversation, which nobody asked for
      if (!s && this.host.alive(last.pid, last.procStart)) return
      // one that ended by itself meanwhile comes here too: somebody asked for that
      this.move(s ?? last).catch((err: unknown) => console.warn(`[claude ${id}] could not be taken over: ${err instanceof Error ? err.message : String(err)}`))
    }, this.opts.pollMs ?? 1000)
    timer.unref?.()
    this.waiting.set(id, timer)
  }

  /** Nothing of it is at work: it could be closed without cutting anything off. Null when it doesn't run any more. */
  done(id: string): boolean | null {
    const s = this.running().find((r) => r.sessionId === id)
    return s ? !this.moving.has(id) && this.isDone(s) : null
  }

  /**
   * Closes Claude Code in a window and opens the same conversation there again, which is how a session gets a new version:
   * with the login, the permission mode and the options it had. What stood half-written in its message box is put back.
   * Resolves once it is up, also when it asks something first that somebody has to answer.
   */
  async reopen(id: string): Promise<void> {
    const s = this.running().find((r) => r.sessionId === id)
    const tmux = tmuxOf(s?.tmux)
    if (!s || !tmux || !isPersons(s)) throw new BusyError('That session isn’t open in tmux any more.')
    if (!this.transcript(id)) throw new BusyError('Nothing has been said in it yet. Close it there, and start a new session.')
    const { title, profile, cwd } = this.toSession(s)
    const said = (await this.feed(id)?.all()) ?? []
    const spoken = said.map((e) => e.event)
    const last = spoken.findLast((e) => e.kind === 'mode')
    const effort = spoken.findLast((e) => e.kind === 'context')?.effort
    const argv = this.host.args(s.pid)
    const kept = keptOptions(argv)
    // it goes on with the model that answered last, which while planning, or right after somebody picked one, is another
    const pick = said.findLast((e) => e.event.kind === 'picked' && e.event.model !== undefined && e.ts >= (s.startedAt ?? 0))?.event
    const model = (pick?.kind === 'picked' && pick.model && modelBy(pick.model)) || (pick ? undefined : modelIn(argv))
    const { draft, to } = await this.inWindow(id, async (pane) => {
      const left = await pane.leave()
      const now = this.running().find((r) => r.sessionId === id)
      if (!now || !this.isDone(now)) throw new BusyError('Claude is at work in it.')
      const mode = left.mode ?? (last?.kind === 'mode' && isClaudeMode(last.mode) ? last.mode : 'default')
      const command = [this.resume({ id, profile, mode }), ...(model ? [`--model ${plain(model)}`] : []), ...(effort && (EFFORTS as readonly string[]).includes(effort) ? [`--effort ${effort}`] : []), ...kept.map(plain)].join(' ')
      this.moving.set(id, s)
      this.reopening.add(id)
      try {
        this.host.end(s.pid)
        for (let i = 0; this.host.alive(s.pid, s.procStart); i++) {
          if (i >= (this.opts.endTries ?? 100)) throw new BusyError(`Claude Code is taking long to end in ${pane.name}. Look there.`)
          await new Promise((r) => setTimeout(r, 100))
        }
        for (let i = 0; i < 30 && !(await this.atPrompt(tmux.pane)); i++) await new Promise((r) => setTimeout(r, this.opts.tickMs ?? 50))
        const window = await this.windowFor({ title, cwd, tmux })
        const now = Date.now()
        this.opening.set(id, { title, profile, cwd, to: window, at: now, since: now, asks: false })
        await this.host.tmux(['send-keys', '-t', window.pane, 'C-u'])
        await this.host.tmux(['send-keys', '-t', window.pane, '-l', command])
        await this.host.tmux(['send-keys', '-t', window.pane, 'Enter'])
        this.lookAfter(id)
        return { draft: left.draft, to: window }
      } catch (err) {
        this.opening.delete(id)
        throw left.draft && !this.host.alive(s.pid, s.procStart) ? withDraft(err, left.draft) : err
      } finally {
        this.moving.delete(id)
        this.reopening.delete(id)
      }
    })
    const back = () => this.running().some((r) => r.sessionId === id && r.pid !== s.pid)
    while (!back() && this.opening.has(id)) await new Promise((r) => setTimeout(r, this.opts.pollMs ?? 250))
    if (!back()) throw withDraft(new BusyError(`Claude Code didn’t start again in tmux ${to.session}. The conversation is among the earlier ones.`), draft)
    if (!draft) return
    try {
      await this.inWindow(id, (pane) => pane.begin(draft))
    } catch (err) {
      throw withDraft(err, draft)
    }
  }

  /** Two processes must never write one conversation: this one starts only after the one in the terminal is gone. */
  private async move(s: Running): Promise<void> {
    const { id, title, profile, cwd, tmux } = this.toSession(s)
    if (!this.transcript(id)) throw new BusyError('It has no conversation yet. Start a new session here instead.')
    const session = { id, title, profile, cwd, ...(tmux ? { tmux } : {}) }
    this.moving.set(id, s)
    try {
      this.opts.onTaking(session)
      if (this.host.alive(s.pid, s.procStart)) this.host.end(s.pid)
      for (let i = 0; this.host.alive(s.pid, s.procStart); i++) {
        if (i >= (this.opts.endTries ?? 100)) throw new Error('Claude Code in the terminal is taking long to end. Once it has, the session is in the list here.')
        await new Promise((r) => setTimeout(r, 100))
      }
      this.opts.onTaken({ ...session, events: (await this.feed(id)?.all()) ?? [] })
    } finally {
      this.moving.delete(id)
    }
  }

  /**
   * Start a session in tmux: in the window it came from when that waits at a prompt in the right folder, else in a new
   * one. Claude Code only finds a conversation from the folder it was started in. `release` ends the process here, and
   * `left` says that the session is a terminal's from now on.
   */
  async start(s: { id: string; title: string; profile: string; cwd: string; mode: ClaudeMode; tmux?: TmuxWindow }, release: () => Promise<void>, left: (to: TmuxWindow) => void): Promise<TmuxWindow> {
    if (!UUID.test(s.id)) throw new Error('Not a Claude Code session')
    const held = this.holds(s.id)
    if (held) throw new BusyError(held)
    const start: { to?: TmuxWindow; late: boolean } = { late: false }
    // from the first moment: a message that comes in while it moves would start a process here
    this.starting.set(s.id, start)
    try {
      const command = this.resume(s)
      await release()
      const to = await this.windowFor(s)
      left(to)
      start.to = to
      // clears a half-typed line first
      await this.host.tmux(['send-keys', '-t', to.pane, 'C-u'])
      await this.host.tmux(['send-keys', '-t', to.pane, '-l', command])
      await this.host.tmux(['send-keys', '-t', to.pane, 'Enter'])
      for (let i = 0; this.startedAt(s.id) === null; i++) {
        if (i >= (this.opts.startTries ?? 150)) throw new BusyError(stillStarting(to))
        await new Promise((r) => setTimeout(r, 100))
      }
      return to
    } finally {
      start.late = start.to !== undefined && this.startedAt(s.id) === null
      if (!start.late) this.arrived(s.id)
      else await this.settle(s.id)
    }
  }

  /** Start a new session in a tmux session of its own. It is in the list from now on, also while Claude Code asks something before it is up. */
  async begin({ cwd, mode, profile, options = {}, name, model }: StartInTmuxBody & { cwd: string; mode: ClaudeMode; profile: string }): Promise<TerminalSession> {
    const id = randomUUID()
    const title = name || path.basename(cwd) || cwd
    const command = [
      `${this.command(profile)} --session-id ${id}`,
      ...(name ? [`--name ${quoted(name)}`] : []),
      modeFlag(mode),
      ...(model ? [`--model ${quoted(model)}`] : []),
      ...(options.effort ? [`--effort ${options.effort}`] : []),
      ...(options.fallbackModel ? [`--fallback-model ${options.fallbackModel}`] : []),
      // takes all that follows it
      ...(options.additionalDirectories?.length ? [`--add-dir ${options.additionalDirectories.map(quoted).join(' ')}`] : []),
    ].join(' ')
    const to = await this.windowFor({ title, cwd })
    const now = Date.now()
    this.opening.set(id, { title, profile, cwd, to, at: now, since: now, asks: false })
    try {
      await this.host.tmux(['send-keys', '-t', to.pane, '-l', command])
      await this.host.tmux(['send-keys', '-t', to.pane, 'Enter'])
    } catch (err) {
      this.opening.delete(id)
      throw err
    }
    this.lookAfter(id)
    return this.list().find((s) => s.id === id)!
  }

  /** Until Claude Code is up: does its window ask something, or is it over? */
  private lookAfter(id: string): void {
    const again = () => setTimeout(() => void look().catch(() => this.opening.delete(id)), this.opts.pollMs ?? 250).unref()
    const look = async () => {
      this.running()
      const o = this.opening.get(id)
      if (!o) return
      if (await this.atPrompt(o.to.pane)) {
        // it was told not to go on, or Claude Code never ran
        if (o.asks || Date.now() - o.at > (this.opts.launchMs ?? LAUNCH_MS)) return void this.opening.delete(id)
      } else {
        const now = asks(await new Pane(this.host.tmux, o.to.pane, '').screen())
        if (now !== o.asks) Object.assign(o, { asks: now, since: Date.now() })
      }
      again()
    }
    again()
  }

  private resume(s: { id: string; profile: string; mode: ClaudeMode }): string {
    return `${this.command(s.profile)} --resume ${s.id} ${modeFlag(s.mode)}`
  }

  private async windowFor(s: { title: string; cwd: string; tmux?: TmuxWindow }): Promise<TmuxWindow> {
    if (s.tmux) {
      const [name, program, folder] = (await this.host.tmux(['display-message', '-p', '-t', s.tmux.pane, '#{session_name}\n#{pane_current_command}\n#{pane_current_path}']).catch(() => '')).split('\n')
      if (name && SHELL.test(program ?? '') && folder === s.cwd) return { session: name, pane: s.tmux.pane }
    }
    return newWindow(this.host.tmux, s.tmux?.session ?? s.title, s.cwd, 'claude')
  }

  /** How a shell starts Claude Code as a profile. */
  command(profile: string): string {
    const dir = this.opts.profiles.folders().find((p) => p.name === profile)
    if (!dir) throw new Error(`The profile “${profile}” isn’t signed in on this host any more.`)
    return dir.plain ? 'claude' : `CLAUDE_CONFIG_DIR='${dir.dir.replaceAll("'", `'\\''`)}' claude`
  }
}

/**
 * Looks after sessions that go on in a terminal while nobody has the page open: the process here must not stay beside
 * the one there. Picks up the moves to tmux this program was in the middle of when it ended last.
 */
export function keepApart(store: Pick<SessionStore, 'list' | 'yieldTo'>, terminals: Terminals, everyMs = 3000): () => void {
  for (const s of store.list()) if (s.starting && s.tmux) terminals.expect(s.id, s.tmux)
  const timer = setInterval(() => {
    try {
      store.yieldTo(terminals.open())
    } catch (err) {
      console.warn(`[claude] could not look at the sessions in terminals: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, everyMs)
  timer.unref()
  return () => clearInterval(timer)
}
