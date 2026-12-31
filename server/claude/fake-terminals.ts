import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fakeShell } from '../host-sessions/fake-shell.ts'
import { CHART } from './fake-files.ts'
import { FakePane, type FakeModel } from './fake-pane.ts'
import { Terminals, type TerminalsOptions } from './terminals.ts'
import type { TranscriptFeed } from './transcript.ts'

type Entry = Record<string, unknown>

const MINUTE = 60_000
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-')
let count = 0
const nextUuid = () => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`

const said = (text: string): Entry => ({ type: 'user', uuid: nextUuid(), origin: { kind: 'human' }, message: { role: 'user', content: text } })
const task = (text: string): Entry => ({ type: 'user', uuid: nextUuid(), message: { role: 'user', content: text } })
const block = (content: Entry, stop_reason: string | null, model = 'claude-opus-5-5'): Entry => ({ type: 'assistant', uuid: nextUuid(), effort: 'high', message: { id: `msg_${count}`, role: 'assistant', model, stop_reason, content: [content], usage: { input_tokens: 4, cache_creation_input_tokens: 900, cache_read_input_tokens: 61_000 + count * 40, output_tokens: 300 } } })
const answer = (text: string, model?: string) => block({ type: 'text', text }, 'end_turn', model)
const words = (text: string, model?: string) => block({ type: 'text', text }, 'tool_use', model)
const call = (id: string, name: string, input: Entry, model?: string) => block({ type: 'tool_use', id, name, input }, 'tool_use', model)
const thought = (thinking: string) => block({ type: 'thinking', thinking, signature: 'x' }, null)
const back = (id: string, content: string, failed = false): Entry => ({ type: 'user', uuid: nextUuid(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(failed ? { is_error: true } : {}) }] } })
const seen = (id: string): Entry => ({ type: 'user', uuid: nextUuid(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: CHART } }] }] } })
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
  /** left out: a terminal of its own */
  tmux?: string
  status: 'busy' | 'idle'
  sinceMs: number
  lines: Entry[]
  agents?: Agent[]
}

const HAIKU = 'claude-haiku-4-5'

/** what `/model` lists in a window here: the same as the login's, in `fake-query.ts` */
const ALL = ['low', 'medium', 'high', 'xhigh', 'max']
const MODELS: Array<FakeModel & { id: string }> = [
  { label: 'Default (recommended)', efforts: ALL, id: 'claude-opus-5-5' },
  { label: 'Opus 5.5', efforts: ALL, id: 'claude-opus-5-5' },
  { label: 'Sonnet 5.5', efforts: ALL.slice(0, 3), id: 'claude-sonnet-5-5' },
  { label: 'Haiku 4.5', efforts: [], id: HAIKU },
  { label: 'Opus 4.8', efforts: ALL, older: true, id: 'claude-opus-4-8' },
]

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
    id: '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a02', name: 'log-rotation', profile: 'claude', cwd: '/srv/tools', status: 'busy', sinceMs: 2 * MINUTE,
    lines: [said('Write the logrotate rule for the gateway.'), words('I’ll look at the current rules first.'), call('toolu_l1', 'Bash', { command: 'ls /etc/logrotate.d', description: 'List the rules' })],
  },
  {
    id: '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0a03', name: 'docs', profile: 'claude-work', cwd: '/srv/docs', tmux: 'docs', status: 'idle', sinceMs: 12 * MINUTE,
    lines: [said('Shorten the install guide.'), answer('The guide is down from 14 steps to 9. Steps 3 to 8 are one script now.'), turn(94_000)],
  },
]

const PAST: Array<{ id: string; title: string; cwd: string; hoursAgo: number; lines: Entry[] }> = [
  { id: '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0b01', title: 'switch-firmware', cwd: '/', hoursAgo: 5, lines: [said('Is there newer firmware for the fabric switch?'), answer('Yes, one release. It fixes the counters of split ports; nothing else in it touches your setup.'), turn(48_000)] },
  { id: '7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0b02', title: 'Clean up the backup script', cwd: '/srv/tools', hoursAgo: 30, lines: [said('The backup script grew over the years. Clean it up.'), answer('It went from 210 lines to 90. The three copies of the retry loop are one function now.'), turn(180_000)] },
  ...['Compare two quantizations', 'Why does node 3 run hotter', 'Draft the storage page', 'Move the logs to the new disk', 'Read the vendor changelog'].map((title, i) => ({
    id: `7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0b1${i}`, title, cwd: '/srv/tools', hoursAgo: 60 + 50 * i, lines: [said(`${title}.`), answer('Done.'), turn(60_000)],
  })),
]

/** Terminal sessions for the simulator: real files in a throwaway home, and processes and a tmux that only exist here. */
export class FakeTerminals extends Terminals {
  private readonly home: string
  private readonly processes: Set<number>
  private readonly windows: Map<string, { session: string; cwd: string; claude?: FakePane; pid?: number }>
  private buffer = ''
  /** the commands that run in windows' shell mode */
  private readonly commands = new Map<string, { pid: number; file: string }>()
  private closed = false
  /** the Claude Code there is on the host: what a window runs is what there was when it started */
  installed = () => '2.1.0'
  private nextPid = 900_000
  private spoke = false

  constructor(home: string, opts: Omit<TerminalsOptions, 'host'>) {
    const processes = new Set<number>()
    const windows = new Map<string, { session: string; cwd: string; claude?: FakePane; pid?: number }>()
    super({
      ...opts,
      pollMs: 300,
      tickMs: 5,
      host: {
        inFront: () => true,
        alive: (pid) => processes.has(pid),
        started: () => '1',
        shell: (_, command) => {
          const its = this.commands.get(command)
          return its ? { pid: its.pid, file: its.file } : null
        },
        configDir: () => undefined,
        args: () => ['claude'],
        end: (pid) =>
          void setTimeout(() => {
            processes.delete(pid)
            for (const w of windows.values()) if (w.pid === pid) w.claude = undefined
          }, 50),
        tmux: async (args, input) => this.fakeTmux(args, input),
      },
    })
    this.home = home
    this.processes = processes
    this.windows = windows
    for (const p of PAST) {
      const at = new Date(Date.now() - p.hoursAgo * 3_600_000)
      this.write(p.id, p.cwd, [...p.lines, { type: 'custom-title', customTitle: p.title }].map((l) => ({ cwd: p.cwd, ...l })), at)
      utimesSync(`${this.base(p.id, p.cwd)}.jsonl`, at, at)
    }
    TERMINALS.forEach((t, i) => {
      this.write(t.id, t.cwd, [{ type: 'permission-mode', permissionMode: 'acceptEdits' }, ...t.lines])
      if (t.tmux) this.windows.set(`%${i}`, { session: t.tmux, cwd: t.cwd })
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
  write(id: string, cwd: string, lines: Entry[], at = new Date()): void {
    const file = `${this.base(id, cwd)}.jsonl`
    mkdirSync(path.dirname(file), { recursive: true })
    appendFileSync(file, lines.map((l) => `${JSON.stringify({ timestamp: at.toISOString(), sessionId: id, entrypoint: 'cli', ...l })}\n`).join(''))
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
    let last: Terminal['status'] | 'waiting' = t.status
    const version = this.installed?.() ?? '2.1.0'
    const status = (now: Terminal['status'] | 'waiting' = last, since = Date.now()) => {
      last = now
      writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, sessionId: t.id, cwd: t.cwd, procStart: '1', startedAt: Date.now() - 3600_000, entrypoint: 'cli', kind: 'interactive', ...(t.tmux ? { tmux: `${t.tmux}:@0.${pane}` } : {}), name: t.name, version, status: now, statusUpdatedAt: since }))
    }
    status(t.status, at)
    const w = this.windows.get(pane)
    if (w && !w.claude) Object.assign(w, { claude: this.claude(t, pane, pid, status), pid })
  }

  /** Claude in a window: answers, asks when somebody writes "ask" or "run", works through some "steps", looks at a "chart", and lets a message wait while it is at work. */
  private claude(t: Omit<Terminal, 'lines' | 'agents'>, where: string, pid: number, status: (now?: Terminal['status'] | 'waiting') => void): FakePane {
    let busy = t.status === 'busy'
    const write = (...lines: Entry[]) => this.write(t.id, t.cwd, lines)
    const later = (fn: () => void, ms = 700) => void setTimeout(() => this.closed || fn(), ms).unref()
    const finish = (text: string) => {
      write({ ...answer(text, MODELS[pane.model].id), effort: pane.effort }, turn(1400))
      busy = false
      status('idle')
    }
    const queue: string[] = []
    let running: (() => string) | null = null
    const shell = (command: string): void => {
      if (busy) return later(() => shell(command), 300)
      busy = true
      status('busy')
      const { file, done, stop, clean } = fakeShell(command, t.cwd)
      const pid = this.nextPid++
      this.processes.add(pid)
      this.commands.set(command, { pid, file })
      let stopped = false
      running = () => {
        stopped = true
        stop()
        return command
      }
      void done.then(() => {
        const out = readFileSync(file, 'utf8').trimEnd()
        running = null
        this.processes.delete(pid)
        this.commands.delete(command)
        setTimeout(clean, 1000).unref()
        if (this.closed) return
        if (!stopped) write(task(`<bash-input>${command}</bash-input>`), task(`<bash-stdout>${out}</bash-stdout><bash-stderr></bash-stderr>`))
        if (!stopped) return later(() => finish(`That ran: ${command}`))
        busy = false
        status('idle')
      })
    }
    /** Auto mode refuses a command; a subagent's stands in the transcript of that one. */
    const refuse = (command: string, reason: string, label?: string, agent?: Agent) => {
      const id = `toolu_${count}b${pane.blocked.length}`
      const lines = [call(id, 'Bash', { command, ...(label ? { description: label } : {}) }), { ...back(id, `Permission for this action was denied by the Claude Code auto mode classifier. Reason: [${reason}]. If you have other tasks that don't depend on this action, continue working on those.`, true), toolDenialKind: 'automode-blocked' }]
      // Claude Code doesn't list what a subagent was refused
      if (!agent) pane.blocked.unshift({ command, reason, label: label ?? 'Run shell command' })
      if (agent) this.agent(t.id, t.cwd, { ...agent, lines })
      else write(...lines)
    }
    const pane: FakePane = new FakePane({
      allow: (commands, now) => {
        write({ type: 'system', subtype: 'permission_retry', commands, content: `Told Claude it may retry ${commands[0]}. Auto mode checks it again; this adds no rule.` })
        if (!now) return
        busy = true
        status('busy')
        later(() => {
          for (const command of commands) {
            const at = pane.blocked.findIndex((b) => b.command === command)
            const [{ reason }] = pane.blocked.splice(at, 1)
            // some it refuses whatever anybody says
            if (command.includes('--force')) refuse(command, reason)
            else {
              const id = `toolu_${count}r`
              write(call(id, 'Bash', { command }), back(id, 'done'))
            }
          }
          later(() => finish(commands.some((c) => c.includes('--force')) ? 'Auto mode blocked it again.' : 'That worked this time.'))
        })
      },
      up: () => {
        if (queue.length === 0) return null
        write(...queue.map((content) => ({ type: 'queue-operation', operation: 'popAll', content })))
        return queue.splice(0).join('\n')
      },
      // Claude Code only writes it down between two turns
      pick: (model, effort, once) => {
        if (busy) return
        const how = `Set model to \`${model.label}\` ${once ? 'for this session only' : 'and saved as your default for new sessions'}${model.efforts.length > 0 ? ` with \`${effort}\` effort` : ''}`
        write(task('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>'), task(`<local-command-stdout>${how}</local-command-stdout>`))
      },
      stop: () => {
        if (running) return running()
        if (!busy) return
        write(task('[Request interrupted by user]'))
        busy = false
        status('idle')
      },
      shell,
      send: (text) => {
        if (text === '/clear') {
          // another conversation, in the same window
          const w = this.windows.get(where)
          if (w) w.claude = undefined
          this.run({ ...t, id: randomUUID(), status: 'idle', sinceMs: 0 }, where, pid)
          return
        }
        if (text === '/login') {
          status('waiting')
          const over = () => status('idle')
          const method = () => pane.ask({ lines: ['Login', '', 'Select login method:'], options: ['Claude account with subscription', 'Anthropic Console account'], done: (a) => (a ? code() : over()) })
          const code = () => pane.ask({ lines: ['Login', '', "Browser didn't open? Use the URL below to sign in (c to copy)"], options: [], field: { label: 'Paste code here if prompted', link: `https://sign-in.example.com/authorize?state=${'k7'.repeat(24)}` }, done: (a) => (a ? (a[0].includes('old') ? again() : done()) : over()) })
          const again = () => pane.ask({ lines: ['Login', '', '✘ OAuth error: That code wasn’t accepted. Sign in again to get a new code.', '', 'Press Enter to retry'], options: [], done: (a) => (a ? method() : over()) })
          const done = () => pane.ask({ lines: ['Login', '', 'Login successful. Press Enter to continue…'], options: [], done: over })
          method()
          return
        }
        if (text.startsWith('/rename ')) {
          t.name = text.slice(8).trim()
          return status()
        }
        const images = text.match(/\[Image #\d+\]/g)?.length ?? 0
        if (busy) {
          queue.push(text)
          write({ type: 'queue-operation', operation: 'enqueue', content: text }, { type: 'queue-operation', operation: 'enqueue', content: '<cross-session-message from="another">Done here.</cross-session-message>' })
          later(() => queue.includes(text) && queue.splice(queue.indexOf(text), 1) && write({ type: 'queue-operation', operation: 'remove', content: text }, { type: 'attachment', uuid: nextUuid(), attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', origin: { kind: 'human' } } }, words('I’ll do that next.')), 2500)
          return
        }
        busy = true
        status('busy')
        write(images ? { ...said(''), message: { role: 'user', content: [{ type: 'text', text }, ...Array.from({ length: images }, () => ({ type: 'image' }))] } } : said(text))
        const allowed = /^I allow this exact [^]*?```\n([^]*?)\n```/.exec(text)?.[1]
        if (allowed) {
          later(() => {
            const id = `toolu_${count}w`
            write(call(id, 'Bash', { command: allowed }), back(id, 'done'))
            later(() => finish('That worked this time.'))
          })
        } else if (/\bask\b/i.test(text)) {
          later(() => {
            status('waiting')
            write(words('One question before I start.'), call(`toolu_${count}`, 'AskUserQuestion', { questions: [{ question: 'How much of it should go?', options: [{ label: 'Half' }, { label: 'A third' }] }] }))
            pane.ask({ lines: ['Ask · Length', '', 'How much of it should go?'], options: ['Half', 'A third', 'Type something else'], hints: ['Only the steps', 'The steps and what goes wrong most often'], done: (a) => (status('busy'), later(() => finish(a ? `${a[0]}, then.` : 'I’ll leave the length as it is.'))) })
          })
        } else if (/\brun\b/i.test(text)) {
          later(() => {
            const id = `toolu_${count + 1}`
            status('waiting')
            write(call(id, 'Bash', { command: 'make docs', description: 'Build the docs' }))
            pane.ask({ lines: ['Bash command', '', 'make docs', 'Build the docs', '', 'Do you want to proceed?'], options: ['Yes', 'Yes, and don’t ask again for make commands in /srv/docs', 'No'], done: (a) => (status('busy'), write(back(id, a && a[0] !== 'No' ? 'docs built in 4 s' : 'Not allowed')), later(() => finish(a && a[0] !== 'No' ? 'The docs are built.' : 'Then I won’t build them.'))) })
          })
        } else if (/\brefused\b/i.test(text)) {
          later(() => {
            if (/\ball\b/i.test(text)) for (let i = 14; i > 2; i--) pane.blocked.unshift({ label: 'Run shell command', reason: 'Destructive or Unwanted Actions', command: `rm -r /srv/docs/old-${i}` })
            refuse('git push --force origin main', 'Destructive or Unwanted Actions')
            refuse('cd /srv/docs; for host in web-1 web-2; do\n  ssh $host "systemctl restart docs"\ndone', 'Unauthorized Access', 'Restart the docs on both servers', { id: 'a5f00d', name: 'Publish the docs', type: 'general-purpose', model: 'claude-opus-5-5', toolUseId: 'toolu_pub', lines: [], finished: true })
            later(() => finish('Auto mode blocked two commands, so nothing is published yet.'))
          })
        } else if (/\bchart\b/i.test(text)) {
          const ids = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `toolu_${count}c${n}`)
          later(() => write(...ids.map((id, i) => call(id, 'Read', { file_path: `/srv/docs/chart-${i + 1}.png` })), ...ids.map(seen)))
          later(() => finish('The last bar is the highest.'), 1500)
        } else if (/\bsteps\b/i.test(text)) {
          const n = count
          const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => `toolu_${n}${x}`)
          later(() => write(words('I’ll look for dead links first.'), thought('The links are in the guide and in the index.'), call(a, 'Bash', { command: 'linkcheck docs/', description: 'Check every link' })))
          later(() => write(back(a, '2 of 41 links are dead'), call(b, 'Bash', { command: 'cd /srv/docs && for f in guide.md index.md; do\n  grep -n "old-host" $f | head -3\ndone' })), 1700)
          later(() => write(back(b, 'grep: index.md: No such file', true), call(c, 'Edit', { file_path: '/srv/docs/guide.md', old_string: 'http://old-host/start', new_string: 'https://docs.example.org/start' })), 2400)
          later(() => write(back(c, 'The file has been updated.'), call(d, 'Bash', { command: 'linkcheck docs/', description: 'Check every link again' })), 3100)
          later(() => (write(back(d, 'all 41 links work')), finish('Both links work again.')), 5200)
        } else later(() => finish('Done, in this terminal.'), 1400)
      },
    })
    pane.models = MODELS
    pane.model = 1
    return pane
  }

  /** The window a session runs in here, for a look and a key press. */
  windowOf(id: string): FakePane | undefined {
    const pane = this.list().find((t) => t.id === id)?.tmux?.pane
    return pane === undefined ? undefined : this.windows.get(pane)?.claude
  }

  /** A new session: one whose name says "new" is in a folder Claude Code hasn't seen before. */
  private begun(id: string, line: string, w: { session: string; cwd: string; claude?: FakePane; pid?: number }, target: string): void {
    const name = /--name '([^']+)'/.exec(line)?.[1] ?? path.basename(w.cwd)
    const profile = /\.(claude[\w-]*)' claude/.exec(line)?.[1] ?? 'claude'
    const up = () => {
      w.claude = undefined
      this.run({ id, name, profile, cwd: w.cwd, tmux: w.session, status: 'idle', sinceMs: 0 }, target)
      const mode = { acceptEdits: 'accept edits', auto: 'auto mode' }[/--permission-mode (\w+)/.exec(line)?.[1] ?? '']
      if (mode && w.claude) (w.claude as FakePane).mode = mode
    }
    const later = (fn: () => void) => void setTimeout(() => this.closed || fn(), 400).unref()
    if (!/\bnew\b/.test(name)) return later(up)
    later(() => {
      w.claude = new FakePane({ send: () => undefined, stop: () => undefined })
      w.claude.ask({ bare: true, lines: ['Trust this folder?', '', w.cwd, '', 'Files here can run code without asking.'], options: ['No, exit', 'Yes, I trust this folder'], done: (a) => (a?.[0].startsWith('Yes') ? later(up) : (w.claude = undefined)) })
    })
  }

  private fakeTmux(args: string[], input = ''): string {
    const target = args[args.indexOf('-t') + 1]
    const claude = this.windows.get(target)?.claude
    if (args[0] === 'load-buffer') this.buffer = input
    if (args[0] === 'paste-buffer') claude?.paste(this.buffer)
    if (args[0] === 'capture-pane') return claude?.screen() ?? '$ '
    if (args[0] === 'if-shell') claude?.unless(args)
    if (args[0] === 'send-keys' && claude) {
      for (let n = args[1] === '-N' || args[3] === '-N' ? Number(args[args.indexOf('-N') + 1]) : 1; n > 0; n--) claude.key(args.at(-1) ?? '')
      return ''
    }
    if (args[0] === 'list-sessions') return [...new Set([...this.windows.values()].map((w) => w.session))].join('\n')
    if (args[0] === 'display-message') {
      const w = this.windows.get(target)
      if (args.at(-1) === '#{pane_current_command}') return w ? (w.claude ? 'claude' : 'bash') : ''
      if (args.at(-1)?.startsWith('#{pane_tty}')) return '/dev/pts/1\n0'
      return w ? `${w.session}\nbash\n${w.cwd}` : ''
    }
    if (args[0] === 'new-session') {
      // numbers of windows never come back
      const pane = `%${100 + this.windows.size}`
      this.windows.set(pane, { session: args[args.indexOf('-s') + 1], cwd: args[args.indexOf('-c') + 1] })
      return pane
    }
    const line = args.at(-1) ?? ''
    const begun = /--session-id ([0-9a-f-]{36})/.exec(line)?.[1]
    const here = this.windows.get(target)
    if (begun && here) this.begun(begun, line, here, target)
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
    this.closed = true
    super.close()
    rmSync(this.home, { recursive: true, force: true })
  }
}
