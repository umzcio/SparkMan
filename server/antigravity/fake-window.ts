import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Tmux } from '../host-sessions/tmux.ts'
import { FAKE_MODELS } from './fake-agy.ts'
import { FakeRecords } from './fake-records.ts'
import { AntigravityWindows, type AntigravityWindowsOptions } from './windows.ts'

const WIDE = 100
const rule = '─'.repeat(WIDE)
const MODES = ['default', 'accept-edits', 'plan']

interface Dialog {
  title: string
  body: string[]
  options: string[]
  foot: string
  /** Enter, or its digit, on an option; -1: Esc */
  pick: (n: number) => void
  /** where several can be picked, and words of one's own can be written */
  question?: { at: number; of: number; several: boolean; checked: Set<number>; own: string | null; done: (words?: string) => void }
  at: number
}

/**
 * Scripted stand-in for the Antigravity CLI in a tmux window: it draws the same screen, takes the same keys and writes
 * down the same record. A default turn asks about `df -h /` and says how full the disk is. Words script other paths:
 * "ask me" two questions · "edit" a change to a file · "helper" asks for something that isn't in the conversation ·
 * "long" takes a while · "odd" shows a list nobody knows. "I approve in tmux" answers there, "then you" writes there
 * afterwards, "then quit" ends it, "then clear" goes on with another conversation.
 */
export class FakeAgyTui {
  mode: string
  model: string
  effort: string
  held: string[]
  over = false
  /** takes some time to write down the first message, and puts the one after it in front */
  late = false
  private file: string
  private readonly home: string
  private readonly records: FakeRecords
  private readonly cwd: string
  private readonly wait: number
  private said: string[] = ['  Antigravity CLI 1.6.4', '']
  private draft = ''
  private queue: string[] = []
  private dialog: Dialog | null = null
  private odd = false
  private working = ''
  private step = 0
  private turn = 0

  constructor(typed: string, records: FakeRecords, cwd: string, wait: number) {
    const { home } = records
    this.records = records
    this.home = home
    this.cwd = cwd
    const arg = (name: string) => new RegExp(`--${name} '?([^\\s']+)`).exec(typed)?.[1]
    const id = arg('conversation') ?? randomUUID()
    this.wait = wait
    this.mode = arg('mode') ?? 'default'
    const m = FAKE_MODELS.find((x) => x.value === arg('model')) ?? FAKE_MODELS[0]
    this.model = m.displayName
    this.effort = arg('effort') ?? m.defaultEffort ?? ''
    this.held = [id]
    this.file = this.fileOf(id)
  }

  private fileOf(id: string): string {
    const dir = path.join(this.home, 'brain', id, '.system_generated', 'logs')
    mkdirSync(dir, { recursive: true })
    return path.join(dir, 'transcript_full.jsonl')
  }

  /** /clear: another conversation, with a record of its own once something is said. */
  clear(id: string = randomUUID()): void {
    this.turn++
    this.working = ''
    this.held.push(id)
    this.file = this.fileOf(id)
    this.step = 0
    this.said = ['  Antigravity CLI 1.6.4', '']
  }

  // ---- what it shows ----

  screen(): string {
    const right = [...(this.mode === 'default' ? [] : [this.mode]), ...(this.step > 0 ? [this.model, ...(this.effort ? [this.effort] : [])] : [])].join(' · ')
    const last = (left: string) => (left + right.padStart(WIDE - left.length)).trimEnd()
    if (this.odd) return [...this.said, rule, '>', rule, 'Saved views', '  > Everything', '    Mine', 'enter Open  esc Go Back', last('')].join('\n')
    if (this.dialog) {
      const { title, body, options, foot, at, question: q } = this.dialog
      return [
        ...this.said, title, rule, ...body, '',
        ...options.map((o, i) => `${i === at ? '> ' : '  '}${i + 1}. ${q?.several && i < options.length - 1 ? `[${q.checked.has(i) ? 'x' : ' '}] ` : ''}${o}`),
        ...(q && q.own !== null ? ['  Your answer:', `  ${q.own}`, '', '  enter Submit · esc Back'] : ['', `  ${foot}`]), '', last('esc to cancel'),
      ].join('\n')
    }
    const box = this.draft ? this.draft.split('\n').map((l, i) => (i ? `  ${l}` : `> ${l}`)) : [this.mode === 'default' ? '>' : `\u001b[94m>\u001b[39m \u001b[90m${this.mode === 'plan' ? 'Plan mode: research & plan only' : 'Accept-edits mode: file edits auto-approved'} (shift+tab to cycle)\u001b[39m`]
    return [
      ...this.said, ...(this.working ? [`⣽ ${this.working}`] : []), ...this.queue.map((q) => `▸ ${q}`),
      rule, ...box, rule, last(this.working ? 'esc to cancel' : this.draft ? '' : '? for shortcuts'),
    ].join('\n')
  }

  // ---- what somebody presses ----

  paste(text: string): void {
    if (this.dialog?.question && this.dialog.question.own !== null) this.dialog.question.own += text
    else if (!this.dialog && !this.odd) this.draft += text
  }

  key(k: string): void {
    const d = this.dialog
    if (this.odd) {
      if (k === 'Escape') this.odd = false
      return
    }
    if (d) {
      const q = d.question
      if (k === 'Escape') d.pick(-1)
      else if (q && q.own !== null) {
        if (k === 'Enter') q.done(q.own)
      } else if (k === 'Enter') q?.several ? q.done() : d.pick(d.at)
      else if (/^\d$/.test(k) && Number(k) <= d.options.length) {
        d.at = Number(k) - 1
        if (q && d.at === d.options.length - 1) q.own = ''
        else if (q?.several) {
          if (!q.checked.delete(d.at)) q.checked.add(d.at)
        } else d.pick(d.at)
      }
      return
    }
    if (k === 'Enter') this.enter()
    else if (k === 'C-u') this.draft = ''
    else if (k === 'BTab') this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]
    else if (k === 'Up' && this.queue.length > 0) this.draft = this.queue.splice(0).join('\n')
    else if (k === 'Escape' && this.working) this.stop()
  }

  type(text: string): void {
    this.paste(text)
    this.key('Enter')
  }

  private enter(): void {
    const text = this.draft.trim()
    this.draft = ''
    if (!text) return
    if (this.working) this.queue.push(text)
    else void this.run(text)
  }

  private stop(): void {
    this.turn++
    this.working = ''
    this.dialog = null
    this.said.push('  ⎿  Interrupted · What should Antigravity CLI do instead?')
    this.draft = this.queue.splice(0).join('\n')
  }

  // ---- what it does ----

  private write(line: Record<string, unknown>): void {
    appendFileSync(this.file, `${JSON.stringify({ step_index: this.step, status: 'DONE', created_at: new Date().toISOString(), ...line })}\n`)
    if (this.step++ === 0) this.records.write({ id: this.held.at(-1)!, title: this.said.at(-1)!.replace(/^> /, '').split('\n')[0], cwd: this.cwd })
  }

  private model_(line: Record<string, unknown>): void {
    this.write({ source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 2000, cache_read_tokens: 10_000, output_tokens: 100, ...line })
  }

  private result(content: string, more: Record<string, unknown> = {}): void {
    this.write({ source: 'MODEL', type: 'GENERIC', content: `Created At: 2026-01-01T10:00:00Z\nCompleted At: 2026-01-01T10:00:01Z\n${content}`, ...more })
  }

  private nap(n = 1): Promise<void> {
    return new Promise((r) => setTimeout(r, this.wait * n))
  }

  /** Yes, no, and maybe more in between; the place of what was picked. */
  private ask(title: string, body: string[], options: string[], question?: { at: number; of: number; several: boolean }): Promise<{ n: number; words?: string; checked: number[] }> {
    return new Promise((resolve) => {
      const checked = new Set<number>()
      const done = (n: number, words?: string) => {
        this.dialog = null
        resolve({ n, words, checked: [...checked].sort() })
      }
      this.dialog = {
        title, body, options, at: 0,
        foot: question ? `↑/↓ Navigate · enter ${question.several ? 'Submit' : 'Select'} · esc Skip` : '↑/↓ Navigate',
        pick: (n) => done(n),
        ...(question ? { question: { ...question, checked, own: null, done: (words) => done(question.several ? 0 : options.length - 1, words) } } : {}),
      }
    })
  }

  private async run(text: string): Promise<void> {
    const mine = ++this.turn
    const going = () => mine === this.turn && !this.over
    const lower = text.toLowerCase()
    this.said.push(`> ${text.split('\n').join('\n  ')}`)
    this.working = 'Generating...'
    const user = (words: string) => this.write({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>\n${this.mode === 'plan' ? '/plan ' : ''}${words}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-01-01T10:00:00Z.\n</ADDITIONAL_METADATA>` })
    if (this.late) {
      this.late = false
      while (this.queue.length === 0 && going()) await this.nap()
      user(this.queue.splice(0).join('\n'))
    }
    user(text)
    await this.nap(2)
    if (!going()) return
    const there = async (key: string) => {
      if (!lower.includes('i approve in tmux')) return
      await this.nap(12)
      this.key(key)
    }
    const denied = () => {
      this.result('Step was canceled', { status: 'CANCELED' })
      if (going()) this.stop()
    }
    if (lower.startsWith('/compact')) {
      await this.nap(4)
      if (!going()) return
      this.write({ source: 'SYSTEM', type: 'CHECKPOINT', content: '# Resuming from a compaction' })
    } else if (lower.includes('ask me')) {
      const questions = [{ question: 'Which disk should I check?', options: ['Root', 'Data'], is_multi_select: false }, { question: 'What should I look at?', options: ['Space', 'Speed', 'Health'], is_multi_select: true }]
      this.model_({ tool_calls: [{ name: 'ask_question', args: { questions } }] })
      const answers: string[] = []
      for (const [i, q] of questions.entries()) {
        const a = await this.ask('Question', [`Question ${i + 1}/2: ${q.question}`], [...q.options, 'Write-in...'], { at: i + 1, of: 2, several: q.is_multi_select })
        if (!going()) return
        answers.push(a.n < 0 ? 'User Skipped' : [...(q.is_multi_select ? a.checked.map((n) => q.options[n]) : a.words === undefined ? [q.options[a.n]] : []), ...(a.words ? [a.words] : [])].join(', '))
      }
      this.result(answers.map((a, i) => `A${i + 1}: ${a}`).join('\n'))
      this.model_({ content: `You picked ${answers.join(' and ')}.` })
    } else if (lower.includes('edit')) {
      this.model_({ content: 'I’ll change that.', tool_calls: [{ name: 'edit_file', args: { Path: '/srv/notes.md', Target: 'replicas: 2', Replacement: 'replicas: 3' } }] })
      if (this.mode !== 'accept-edits') {
        void there('1')
        const { n } = await this.ask('Pending edit', ['/srv/notes.md  +1 -1', '  1  -  replicas: 2', '  1  +  replicas: 3', '', '  shift+tab to auto-approve file edits', '', 'Accept this file edit?'], ['Yes, accept this change', 'No, reject this change'])
        if (n !== 0) return denied()
      }
      this.result('Edited file.')
      this.model_({ content: 'Done: there are three replicas now, in [notes.md](file:///srv/notes.md).' })
    } else if (lower.includes('helper')) {
      await this.ask('Command', ['Requesting permission for:', '   uptime', '', 'Run this command?'], ['Yes, run command', 'No, cancel'])
      if (!going()) return
      this.model_({ content: 'The helper says: all is well.' })
    } else if (lower.includes('odd')) {
      this.odd = true
      this.working = ''
      while (this.odd && going()) await this.nap()
      this.working = 'Generating...'
      this.model_({ content: 'That list is closed again.' })
    } else if (lower.includes('long')) {
      await this.nap(60)
      if (!going()) return
      this.model_({ content: 'That took a while.' })
    } else {
      this.model_({ thinking: 'df says it quickest.', tool_calls: [{ name: 'run_command', args: { CommandLine: 'df -h /', WaitMsBeforeAsync: 5000, toolSummary: 'Check disk usage' } }] })
      if (!this.allowed) {
        void there('1')
        const { n } = await this.ask('Command', ['Requesting permission for:', '   df -h /', '', 'Run this command?'], ['Yes, run command', "Yes, and always allow in this conversation for commands that start with\n'df'", "Yes, and always allow for commands that start with 'df' (Persist to settings.json)", 'No, cancel'])
        if (n < 0 || n === 3) return denied()
        this.allowed = n > 0
      }
      this.working = 'Running command...'
      await this.nap(2)
      if (!going()) return
      this.result('Command exited with code 0.\n\nCommand output:\nFilesystem  Size  Used Avail Use% Mounted on\r\n/dev/nvme0n1p2  916G  385G  485G  42% /\r\n', { exit_code: 0 })
      this.model_({ content: 'The root filesystem is **42% full**: 385 GB of 916 GB used.' })
    }
    this.said.push('  (answered)')
    this.working = ''
    if (this.queue.length > 0) return void this.run(this.queue.splice(0).join('\n'))
    if (lower.includes('then you')) {
      await this.nap(20)
      this.type('And now from tmux: check the disk')
    } else if (lower.includes('then quit')) {
      await this.nap(20)
      this.over = true
    } else if (lower.includes('then clear')) {
      await this.nap(20)
      this.clear()
    }
  }

  private allowed = false
}

/** A tmux whose windows know nothing but this. */
export function createFakeAgyWindows(opts: { delayMs?: number; home?: string } & Partial<AntigravityWindowsOptions> = {}): { windows: AntigravityWindows; tmux: Tmux; tui: (id: string) => FakeAgyTui | undefined; again: () => AntigravityWindows; records: FakeRecords; byHand: (session: string, cwd: string) => FakeAgyTui; quit: () => void } {
  const { delayMs = 0, home = mkdtempSync(path.join(os.tmpdir(), 'sparkman-fake-agy-')), ...more } = opts
  const panes: { pane: string; session: string; cwd: string; mark: string; typed: string; tui: FakeAgyTui | null }[] = []
  const records = new FakeRecords(home)
  const buffers = new Map<string, string>()
  const live = (p: (typeof panes)[number]) => (p.tui && !p.tui.over ? p.tui : null)
  const tmux: Tmux = async (args, input) => {
    const [cmd] = args
    const at = panes.find((p) => p.pane === args[args.indexOf('-t') + 1])
    const program = (p: (typeof panes)[number]) => (live(p) ? 'agy' : 'bash')
    const pid = (p: (typeof panes)[number]) => 1000 + panes.indexOf(p)
    if (cmd === 'list-sessions') return ['main', ...panes.map((p) => p.session)].join('\n')
    if (cmd === 'list-panes') return panes.map((p) => [p.mark, p.pane, program(p), p.session, p.cwd, pid(p)].join('\t')).join('\n')
    if (cmd === 'new-session') {
      const pane = `%${300 + panes.length}`
      panes.push({ pane, session: args[args.indexOf('-s') + 1], cwd: args[args.indexOf('-c') + 1], mark: '', typed: '', tui: null })
      return pane
    }
    if (cmd === 'load-buffer') {
      buffers.set(args[args.indexOf('-b') + 1], input ?? '')
      return ''
    }
    if (!at) throw new Error(`no such window: ${args.join(' ')}`)
    const tui = live(at)
    if (cmd === 'set-option') at.mark = args.includes('-u') ? '' : args.at(-1)!
    if (cmd === 'display-message') return args.at(-1)!.replace('#{pane_current_command}', program(at)).replace('#{pane_pid}', String(pid(at))).replace('#{pane_in_mode}', '0')
    if (cmd === 'capture-pane') return tui?.screen() ?? '$'
    if (cmd === 'paste-buffer') tui?.paste(buffers.get(args[args.indexOf('-b') + 1]) ?? '')
    if (cmd === 'send-keys' && args.includes('-l')) at.typed = args.at(-1)!
    else if (cmd === 'send-keys') {
      const key = args.at(-1)!
      if (tui) tui.key(key)
      else if (key === 'Enter' && / --conversation /.test(at.typed)) at.tui = new FakeAgyTui(at.typed, records, at.cwd, delayMs)
    }
    return ''
  }
  const on = (pid: number) => {
    const p = panes[pid - 1000]
    return (p && live(p)?.held.at(-1)) ?? null
  }
  const again = () => new AntigravityWindows({ startsDir: path.join(home, 'starts'), home, tmux, on, freshMs: 100, tickMs: 20, everyMs: 60, typeMs: 10, ...more })
  /** somebody types `agy` in a tmux session of their own */
  const byHand = (session: string, cwd: string) => {
    const tui = new FakeAgyTui('agy', records, cwd, delayMs)
    panes.push({ pane: `%${300 + panes.length}`, session, cwd, mark: '', typed: 'agy', tui })
    return tui
  }
  /** nothing writes any more */
  const quit = () => panes.forEach((p) => p.tui && (p.tui.over = true))
  return { records, byHand, quit, windows: again(), tmux, tui: (id) => panes.flatMap((p) => live(p) ?? []).find((t) => t.held.includes(id)), again }
}
