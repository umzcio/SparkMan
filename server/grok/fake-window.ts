import type { GrokMode } from '../../src/host-sessions/protocol.ts'
import { createFakeScreens, type FakeTui } from '../host-sessions/fake-screens.ts'
import type { Tmux } from '../host-sessions/tmux.ts'
import type { FakeRecords } from './fake-records.ts'
import { FAKE_MODELS, FakeTalk, type Allowed, type FakeCall, type FakeQuestion } from './fake-talk.ts'
import { GrokRecords } from './records.ts'
import { GrokWindows, type GrokWindowsOptions } from './windows.ts'

const WIDE = 100
const YES = 'Yes, proceed'
const EDITS = 'Yes, allow edits in notes/ and memory for this session'
const NO = 'No, reject (type to add feedback)'

/** Where somebody is with what it asks. */
type Dialog =
  | { kind: 'permit'; text: string[]; options: { key: string; label: string }[]; pick: (a: Allowed) => void }
  | { kind: 'questions'; all: FakeQuestion[]; at: number; picked: Set<number>[]; words: string[]; writing: boolean; done: (a: string[][] | null) => void }
  | { kind: 'plan'; text: string; writing: boolean }
  | { kind: 'odd' }

/**
 * Scripted stand-in for Grok Build in a tmux window: it draws the same screen, takes the same keys and writes down the same
 * record. What it answers is in `FakeTalk`. "odd" shows a list nobody knows. "I approve in tmux" answers there, "then you"
 * writes there afterwards, "then quit" ends it, "then new" goes on with another conversation.
 */
export class FakeGrokTui implements FakeTui {
  over = false
  talk!: FakeTalk
  held: string[] = []
  dialog: Dialog | null = null
  queue: string[] = []
  private readonly records: FakeRecords
  private readonly cwd: string
  private readonly delay: number
  private readonly pid: number
  private draft = ''
  private images = 0
  private row = -1
  private above = false
  private armed = false
  private lines: string[] = []
  private text = ''

  constructor(typed: string, records: FakeRecords, cwd: string, delay: number, pid: number) {
    this.records = records
    this.cwd = cwd
    this.delay = delay
    this.pid = pid
    this.another(/ -r '?([\w-]+)/.exec(typed)?.[1])
    const mode = / --permission-mode (\w+)/.exec(typed)?.[1]
    if (mode === 'plan') this.talk.agent = 'plan'
    this.talk.auto = mode === 'auto'
    this.talk.never = typed.includes('--always-approve')
  }

  /** /new, or its first: Grok keeps those it had. */
  another(id?: string): void {
    const c = (id && this.records.of(id)) || this.records.create(this.cwd)
    if (!this.records.hold(c.id, this)) {
      this.over = true
      return
    }
    const { auto = false, never = false } = this.talk ?? {}
    this.held.push(c.id)
    this.records.opened(c.id, this.pid)
    this.talk = new FakeTalk(c, this.records, {
      plan: null,
      said: (kind, piece) => kind === 'text' && (this.text += piece),
      call: (call, status) => status !== 'in_progress' && this.lines.push(`   ◆ ${call.kept.name}`),
      task: () => {},
      retry: () => {},
      permit: (call) => this.permit(call),
      answer: (_, all) => new Promise((done) => (this.dialog = { kind: 'questions', all, at: 0, picked: all.map(() => new Set()), words: all.map(() => ''), writing: false, done })),
    }, this.delay)
    Object.assign(this.talk, { auto, never })
    this.lines = []
  }

  private permit(call: FakeCall): Promise<Allowed> {
    return new Promise((resolve) => {
      const { command, file_path, description } = call.said.args as Record<string, string | undefined>
      const text = command ? ['', `›  ${description}`, `│ ${command}`, '←/→ widen/narrow scope', ''] : ['', `›  ${file_path ? `Allow Edit to ${file_path}?` : `Allow ${description ?? call.said.name}?`}`, '']
      const options = [...(call.about === 'edit' ? [EDITS, 'Yes', NO] : call.about === 'command' ? [YES, NO, `Never allow: ${command!.split(' ')[0]}`] : [YES, NO]).map((label, i) => ({ key: String(i + 2), label })), { key: '', label: 'Yes, and don’t ask again for anything (always-approve mode)' }]
      this.dialog = { kind: 'permit', text, options, pick: (a) => {
        this.dialog = null
        resolve(a)
      } }
    })
  }

  get mode(): GrokMode {
    const { agent, auto, never } = this.talk
    return agent === 'plan' || agent === 'ask' ? agent : never ? 'always-approve' : auto ? 'auto-review' : 'default'
  }

  // ---- what it shows ----

  private box(marks: string, inside: string[], foot: string): string[] {
    const side = (l: string) => `  │ ${l.padEnd(WIDE - 6)} │`
    return [`  ╭${'─'.repeat(WIDE - 4)}╮`, ...inside.map(side), `  ╰${'─'.repeat(20)} ${marks} ─╯`, `  ${foot}  [unified]`]
  }

  screen(): string {
    const { c, busy, agent, auto, never } = this.talk
    const model = FAKE_MODELS.find((m) => m.modelId === c.model)?.name ?? c.model
    const behind = never ? ' · always-approve' : auto ? ' · auto-review' : ''
    const marks = (more = '') => `${model}${c.effort ? ` (${c.effort})` : ''}${agent === 'default' ? '' : ` · ${agent}${more}`}${behind}`
    const talked = ['  ~/notes                 12k / 256k │ [Dashboard]', '', ...this.lines.slice(-20), ...(busy && this.text ? [`   ${this.text}`] : [])]
    const works = busy ? ['   ⠙ Responding… 0.5s   0.5s ⇣1.24k [stop]'] : []
    const d = this.dialog
    const bar = (all: string[]) => all.map((l) => `  ┃  ${l}`.trimEnd())
    if (d?.kind === 'odd') return [...talked, '  Saved views', '   Everything', '   Mine', '', '  Enter:open  │  Esc:close'].join('\n')
    if (d?.kind === 'permit') return [...talked, ...works, ...bar([...d.text, ...d.options.map((o, i) => `${o.key || ' '} (${i === 0 ? '●' : '○'}) ${o.label}`), '']), '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback'].join('\n')
    if (d?.kind === 'questions') {
      const q = d.all[d.at]
      const mark = (on: boolean) => (q.several ? (on ? '[x]' : '[ ]') : on ? '(●)' : '(○)')
      const own = d.words[d.at] || (d.writing ? ' ' : '')
      return [
        ...talked, ...works,
        ...bar(['', q.question, '', ...q.options.map((o, i) => `${i + 1} ${mark(d.picked[d.at].has(i))} ${o}`), `z ${mark(own !== '')} ${own.trim() || 'Type your answer here'}`, '', `[${d.at + 1}/${d.all.length}] ↑/↓ navigate · ←/→ question · y copy    Enter:select`]),
        d.writing ? '  Enter:submit  │  Esc:back' : '  Tab:next answer  │  Esc:scrollback  │  Shift+x:dismiss',
      ].join('\n')
    }
    if (d?.kind === 'plan') {
      const side = (l: string) => `  │${l.padEnd(WIDE - 4)}│`
      return [...talked, `  ╭─ plan.md ${'─'.repeat(WIDE - 15)}╮`, ...d.text.split('\n').map(side), side('─'.repeat(WIDE - 4)), side('  a approve  |  s request changes  |  q quit plan'), `  ╰${'─'.repeat(WIDE - 4)}╯`, ...this.box(marks(' approval'), [`❯ ${this.draft || (d.writing ? '' : 'Build anything')}`], d.writing ? 'Tab:plan  │  Esc:back' : 'a:approve  │  q:quit plan  │  Tab:prompt')].join('\n')
    }
    const queue = this.queue.length > 0 ? [`   ▾ Queued ${this.queue.length}`, ...this.queue.map((q, i) => `    #${i + 1} ${q.split('\n')[0]}`)] : []
    const foot = this.row >= 0 ? 'x:delete row  │  e:edit  │  Ctrl+c:cancel' : this.above ? 'Space:prompt  │  Ctrl+x:shortcuts' : 'Shift+Tab:mode  │  Ctrl+x:shortcuts'
    return [...talked, ...works, ...queue, ...this.box(marks(), (this.draft || (this.row >= 0 || this.above ? 'Build anything' : '')).split('\n').map((l, i) => `${i ? ' ' : '❯'} ${l}`), foot)].join('\n')
  }

  // ---- what somebody presses ----

  paste(text: string): void {
    const d = this.dialog
    if (d?.kind === 'questions' && d.writing) d.words[d.at] += text
    else if (!d || (d.kind === 'plan' && d.writing)) {
      this.above = false
      this.row = -1
      this.draft += /^\/\S+\.(?:png|jpe?g|gif|webp)$/.test(text) ? `[Image #${++this.images}] ` : text
    }
  }

  key(k: string): void {
    const d = this.dialog
    if (d?.kind === 'odd') {
      if (k === 'Escape') this.dialog = null
      return
    }
    if (k === 'C-c' && d?.kind !== 'plan') return this.cancel()
    if (d?.kind === 'permit') {
      const o = d.options.find((x) => x.key === k)
      if (o) d.pick(o.label === EDITS ? 'always' : o.label.startsWith('Yes') ? 'yes' : 'no')
      return
    }
    if (d?.kind === 'questions') return this.pick(d, k)
    if (d?.kind === 'plan') return this.planned(d, k)
    if (this.row >= 0) {
      if (k === 'x') {
        this.queue.splice(this.row, 1)
        this.row = this.queue.length - 1
        this.above = this.row < 0
      }
      return
    }
    if (this.above) {
      if (k === 'Space') this.above = false
      return
    }
    if (k === 'Enter') this.enter()
    else if (k === 'C-u') this.draft = ''
    else if (k === 'C-b') this.talk.behind = true
    else if (k === 'Up' && !this.draft) this.row = this.queue.length - 1
    else if (k === 'BTab') {
      if (this.talk.agent === 'plan' && !this.talk.busy && !this.talk.auto && !this.talk.never) this.talk.agent = 'ask'
      else if (this.talk.agent !== 'default') {
        this.talk.auto ||= this.talk.agent === 'ask'
        this.talk.agent = 'default'
      } else throw new Error('from here it goes through the one that never asks')
    }
  }

  /** What a person does. */
  type(text: string): void {
    this.paste(text)
    this.key('Enter')
  }

  quit(): void {
    this.over = true
    this.talk.cancel()
    this.talk.tasks.clear()
    this.records.letGo(this)
  }

  private cancel(): void {
    if (this.talk.busy) {
      const d = this.dialog
      this.dialog = null
      this.talk.cancel()
      if (d?.kind === 'permit') d.pick('no')
      if (d?.kind === 'questions') d.done(null)
    } else if (this.armed) this.quit()
    else this.armed = true
  }

  private pick(d: Extract<Dialog, { kind: 'questions' }>, k: string): void {
    const q = d.all[d.at]
    const next = () => {
      if (++d.at < d.all.length) return
      this.dialog = null
      d.done(d.all.map((x, i) => [...[...d.picked[i]].sort().map((n) => x.options[n]), ...(d.words[i] ? [d.words[i]] : [])]))
    }
    if (d.writing) {
      if (k !== 'Enter') return
      d.writing = false
      if (!q.several) next()
    } else if (k === 'z') d.writing = true
    else if (k === 'X') {
      this.dialog = null
      d.done(null)
    } else if (k === 'Enter') next()
    else if (/^\d$/.test(k) && q.options[Number(k) - 1]) {
      const n = Number(k) - 1
      if (!d.picked[d.at].delete(n)) d.picked[d.at].add(n)
      if (!q.several) next()
    }
  }

  private planned(d: Extract<Dialog, { kind: 'plan' }>, k: string): void {
    if (d.writing) {
      if (k === 'Tab') d.writing = false
      if (k !== 'Enter' || !this.draft) return
      const how = this.draft.trim()
      this.draft = ''
      this.dialog = null
      return void this.run(how)
    }
    if (k === 's' || k === 'Tab') d.writing = true
    if (k !== 'a' && k !== 'q') return
    this.dialog = null
    this.talk.plan = null
    this.talk.agent = 'default'
    if (k === 'a') void this.run('Go ahead with the plan.', { own: true }, () => this.talk['say']('Here we go: the disk is 42% full.'))
  }

  private enter(): void {
    const text = this.draft.trim()
    this.draft = ''
    this.armed = false
    if (!text) return
    const images = text.match(/\[Image #\d+\]/g)?.length ?? 0
    const { talk } = this
    if (text === '/plan') talk.agent = 'plan'
    else if (text === '/auto-review') Object.assign(talk, { auto: !talk.auto, never: false })
    else if (text === '/always-approve') Object.assign(talk, { never: !talk.never, auto: false })
    else if (text === '/new') this.another()
    else if (text === '/quit') this.quit()
    else if (talk.busy) this.queue.push(text)
    else if (text === 'odd')
      void this.run(text, {}, async () => {
        this.dialog = { kind: 'odd' }
        while (this.dialog && !this.over) await this.nap()
      })
    else if (text === '/compact') void talk.compact()
    else void this.run(text, { images })
  }

  private async run(text: string, more: { own?: boolean; images?: number } = {}, what?: () => Promise<void>): Promise<void> {
    const { talk } = this
    this.lines.push(`   ❯ ${text.split('\n')[0]}`)
    this.text = ''
    const lower = text.toLowerCase()
    if (lower.includes('i approve in tmux')) void (async () => {
      while (this.dialog?.kind !== 'permit') await this.nap()
      await this.nap(12)
      this.key(this.dialog.options.find((o) => /^Yes(?:, proceed)?$/.test(o.label))!.key)
    })()
    const { error } = await talk.run(text, more, what)
    this.lines.push(`   ${this.text}`, ...(error ? [`  ┃  Retry failed: rate_limit: ${error}`] : ['   Worked for 0.5s']))
    if (this.over) return
    const next = this.queue.shift()
    this.row = -1
    if (next !== undefined) return this.run(next)
    if (talk.plan && talk.agent === 'plan') this.dialog = { kind: 'plan', text: talk.plan.text, writing: false }
    if (lower.includes('then you')) {
      await this.nap(20)
      this.type('And now from tmux: check the disk')
    } else if (lower.includes('then quit')) {
      await this.nap(20)
      this.quit()
    } else if (lower.includes('then new')) {
      await this.nap(20)
      this.another()
    }
  }

  private nap(n = 1): Promise<void> {
    return new Promise((r) => setTimeout(r, this.delay * n))
  }
}

export interface FakeGrokWindows {
  windows: GrokWindows
  tmux: Tmux
  tui: (id: string) => FakeGrokTui | undefined
  /** what a SparkMan that was started anew has */
  again: () => GrokWindows
  byHand: (session: string, cwd: string) => FakeGrokTui
  quit: () => void
}

/** A tmux whose windows know nothing but Grok. */
export function createFakeGrokWindows(records: FakeRecords, opts: { delayMs?: number } & Partial<GrokWindowsOptions> = {}): FakeGrokWindows {
  const { delayMs = 0, ...more } = opts
  const { tmux, program, end, on, byHand, quit, all } = createFakeScreens('grok', (typed, cwd, pid) => (/(?:^| )'?grok'?(?: |$)/.test(typed) ? new FakeGrokTui(typed, records, cwd, delayMs, pid) : null))
  const again = () => new GrokWindows({ records: new GrokRecords(records.home, 100), tmux, program, end, on: (pid) => on(pid)?.held.at(-1) ?? null, freshMs: 100, tickMs: 20, everyMs: 60, typeMs: 10, ...more })
  return { tmux, again, windows: again(), byHand: (session, cwd) => byHand(session, cwd, 'grok'), tui: (id) => all().find((t) => t.held.includes(id)), quit }
}
