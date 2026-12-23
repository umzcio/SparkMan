import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Terminals, type TerminalsOptions } from './terminals.ts'
import type { TranscriptFeed } from './transcript.ts'

type Entry = Record<string, unknown>

const MINUTE = 60_000
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-')
let count = 0
const nextUuid = () => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`

const said = (text: string): Entry => ({ type: 'user', uuid: nextUuid(), origin: { kind: 'human' }, message: { role: 'user', content: text } })
const task = (text: string): Entry => ({ type: 'user', uuid: nextUuid(), message: { role: 'user', content: text } })
const block = (content: Entry, stop_reason: string | null, model = 'claude-opus-5-5'): Entry => ({ type: 'assistant', uuid: nextUuid(), message: { id: `msg_${count}`, role: 'assistant', model, stop_reason, content: [content] } })
const answer = (text: string, model?: string) => block({ type: 'text', text }, 'end_turn', model)
const words = (text: string, model?: string) => block({ type: 'text', text }, 'tool_use', model)
const call = (id: string, name: string, input: Entry, model?: string) => block({ type: 'tool_use', id, name, input }, 'tool_use', model)
const back = (id: string, content: string): Entry => ({ type: 'user', uuid: nextUuid(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })
const turn = (durationMs: number): Entry => ({ type: 'system', subtype: 'turn_duration', uuid: nextUuid(), durationMs })

interface Agent {
  id: string
  name: string
  type: string
  model: string
  toolUseId: string
  lines: Entry[]
  finished?: boolean
}

interface Terminal {
  id: string
  name: string
  profile: string
  cwd: string
  tmux: string
  status: 'busy' | 'idle'
  sinceMs: number
  lines: Entry[]
  agents?: Agent[]
}

const HAIKU = 'claude-haiku-4-5'

const TERMINALS: Terminal[] = [
  {
    id: '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a01', name: 'nightly-suite', profile: 'claude', cwd: '/srv/evals', tmux: 'evals', status: 'busy', sinceMs: 4 * MINUTE,
    lines: [
      said('Is the suite still on schedule?'),
      words('Checking the rate of the last hour.'),
      call('toolu_n1', 'Bash', { command: 'tail -3 suite.log', description: 'Read the end of the log' }),
      back('toolu_n1', '36 of 89\n37 of 89\n38 of 89'),
      words('**38 of 89** are done, at 8.2 per hour. I’m comparing that with the three runs before it.'),
      call('toolu_n2', 'Agent', { description: 'Compare with earlier runs', subagent_type: 'general-purpose', prompt: 'Compare the rate of the running suite with the three runs before it.' }),
      call('toolu_n3', 'Agent', { description: 'Read the failed tasks', subagent_type: 'Explore', prompt: 'Group the failed tasks by cause.' }),
    ],
    agents: [
      { id: 'a1compare', name: 'Compare with earlier runs', type: 'general-purpose', model: 'claude-opus-5-5', toolUseId: 'toolu_n2', lines: [task('Compare the rate of the running suite with the three runs before it. Report the four rates.'), words('I’ll count finished tasks per hour in the four result folders.'), call('toolu_a1', 'Bash', { command: 'ls runs/ | tail -4', description: 'List the last four runs' }), back('toolu_a1', 'run-21\nrun-22\nrun-23\nrun-24'), call('toolu_a2', 'Bash', { command: 'python3 rates.py --last 4', description: 'Count results per hour' })] },
      { id: 'a2failed', name: 'Read the failed tasks', type: 'Explore', model: HAIKU, toolUseId: 'toolu_n3', lines: [task('Read the logs of the tasks that failed so far and group them by cause.'), words('Six logs have an error. Four are the same time-out.', HAIKU), call('toolu_a3', 'Read', { file_path: '/srv/evals/runs/run-24/task-31/log.txt' }, HAIKU)] },
      { id: 'a3disk', name: 'Check the disk space', type: 'Explore', model: HAIKU, toolUseId: 'toolu_n0', finished: true, lines: [task('Is there enough disk space for the rest of the suite?'), answer('There is enough for the rest of the suite.', HAIKU)] },
    ],
  },
  {
    id: '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a02', name: 'log-rotation', profile: 'claude', cwd: '/srv/tools', tmux: 'tools', status: 'busy', sinceMs: 2 * MINUTE,
    lines: [said('Write the logrotate rule for the gateway.'), words('I’ll look at the current rules first.'), call('toolu_l1', 'Bash', { command: 'ls /etc/logrotate.d', description: 'List the rules' })],
  },
  {
    id: '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a03', name: 'docs', profile: 'claude-work', cwd: '/srv/docs', tmux: 'docs', status: 'idle', sinceMs: 12 * MINUTE,
    lines: [said('Shorten the install guide.'), answer('The guide is down from 14 steps to 9. Steps 3 to 8 are one script now.'), turn(94_000)],
  },
]

/** Terminal sessions for the simulator: real files in a throwaway home, and processes and a tmux that only exist here. */
export class FakeTerminals extends Terminals {
  private readonly home: string
  private readonly processes: Set<number>
  private readonly windows: Map<string, { session: string; cwd: string }>
  private nextPid = 900_000
  private spoke = false

  constructor(home: string, opts: Omit<TerminalsOptions, 'host'>) {
    const processes = new Set<number>()
    const windows = new Map<string, { session: string; cwd: string }>()
    super({
      ...opts,
      pollMs: 300,
      host: {
        alive: (pid) => processes.has(pid),
        configDir: () => undefined,
        end: (pid) => void setTimeout(() => processes.delete(pid), 50),
        tmux: async (args) => this.fakeTmux(args),
      },
    })
    this.home = home
    this.processes = processes
    this.windows = windows
    TERMINALS.forEach((t, i) => {
      this.write(t.id, t.cwd, t.lines)
      this.windows.set(`%${i}`, { session: t.tmux, cwd: t.cwd })
      this.run(t, `%${i}`)
      for (const a of t.agents ?? []) this.agent(t.id, t.cwd, a)
    })
  }

  /** The first look at the running suite: a moment later it says something new. */
  override feed(id: string, agent?: string): TranscriptFeed | null {
    const suite = TERMINALS[0]
    if (id === suite.id && agent === undefined && !this.spoke) {
      this.spoke = true
      setTimeout(() => this.write(suite.id, suite.cwd, [words('Task 39 of 89 is done too.')]), 1500).unref()
    }
    return super.feed(id, agent)
  }

  override async take(id: string, wait: boolean): Promise<void> {
    await super.take(id, wait)
    const t = TERMINALS.find((x) => x.id === id)
    if (!wait || !t || t.status !== 'busy') return
    // Claude gets done a moment after somebody asked to wait for that
    setTimeout(() => {
      this.write(id, t.cwd, [back('toolu_l1', 'nginx\nsyslog'), answer('The rule is in place: weekly, four kept.'), turn(130_000)])
      this.run({ ...t, status: 'idle', sinceMs: 0 }, `%${TERMINALS.indexOf(t)}`, 900_000 + TERMINALS.indexOf(t))
    }, 1500).unref()
  }

  private base(id: string, cwd: string): string {
    return path.join(this.home, '.claude/projects', folderOf(cwd), id)
  }

  /** Adds lines to a session's transcript. */
  write(id: string, cwd: string, lines: Entry[]): void {
    const file = `${this.base(id, cwd)}.jsonl`
    mkdirSync(path.dirname(file), { recursive: true })
    appendFileSync(file, lines.map((l) => `${JSON.stringify({ timestamp: new Date().toISOString(), sessionId: id, entrypoint: 'cli', ...l })}\n`).join(''))
  }

  /** Writes a subagent's files, or adds to them. */
  agent(id: string, cwd: string, a: Agent): void {
    if (!existsSync(`${this.base(id, cwd)}.jsonl`)) this.write(id, cwd, [])
    const file = path.join(this.base(id, cwd), 'subagents', `agent-${a.id}`)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(`${file}.meta.json`, JSON.stringify({ agentType: a.type, description: a.name, toolUseId: a.toolUseId, model: a.model, spawnDepth: 1, ...(a.finished ? { finished: true } : {}) }))
    appendFileSync(`${file}.jsonl`, a.lines.map((l) => `${JSON.stringify({ timestamp: new Date().toISOString(), isSidechain: true, agentId: a.id, ...l })}\n`).join(''))
  }

  /** One of the two subagents of a session here: `ask` waits for permission, the answer ends it. */
  subagent(id: string, cwd: string, a: { id: string; name: string; toolUseId: string; prompt: string; text?: string; done?: boolean }): void {
    const lines = a.done ? [answer(a.text ?? 'Done.')] : [task(a.prompt), words(a.text ?? 'On it.')]
    this.agent(id, cwd, { id: a.id, name: a.name, type: 'general-purpose', model: 'claude-opus-5-5', toolUseId: a.toolUseId, lines, ...(a.done ? { finished: true } : {}) })
  }

  private run(t: Omit<Terminal, 'lines' | 'agents'>, pane: string, known?: number): void {
    const pid = known ?? this.nextPid++
    this.processes.add(pid)
    const dir = path.join(this.home, `.${t.profile}`, 'sessions')
    mkdirSync(dir, { recursive: true })
    const at = Date.now() - t.sinceMs
    writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, sessionId: t.id, cwd: t.cwd, procStart: '1', startedAt: Date.now() - 3600_000, entrypoint: 'cli', kind: 'interactive', tmux: `${t.tmux}:@0.${pane}`, name: t.name, status: t.status, statusUpdatedAt: at }))
  }

  private fakeTmux(args: string[]): string {
    const target = args[args.indexOf('-t') + 1]
    if (args[0] === 'list-sessions') return [...new Set([...this.windows.values()].map((w) => w.session))].join('\n')
    if (args[0] === 'display-message') {
      const w = this.windows.get(target)
      if (args.at(-1) === '#{pane_current_command}') return w ? 'bash' : ''
      return w ? `${w.session}\nbash\n${w.cwd}` : ''
    }
    if (args[0] === 'new-session') {
      const pane = `%${this.windows.size}`
      this.windows.set(pane, { session: args[args.indexOf('-s') + 1], cwd: args[args.indexOf('-c') + 1] })
      return pane
    }
    const resumed = /--resume ([0-9a-f-]{36})/.exec(args.at(-1) ?? '')?.[1]
    const w = this.windows.get(target)
    if (resumed && w) {
      const t = TERMINALS.find((x) => x.id === resumed)
      if (!t) this.write(resumed, w.cwd, [])
      this.run({ id: resumed, name: t?.name ?? 'session', profile: t?.profile ?? 'claude', cwd: w.cwd, tmux: w.session, status: 'idle', sinceMs: 0 }, target)
    }
    return ''
  }

  override close(): void {
    super.close()
    rmSync(this.home, { recursive: true, force: true })
  }
}
