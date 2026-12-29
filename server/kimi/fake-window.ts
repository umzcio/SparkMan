import path from 'node:path'
import { createFakeScreens, type FakeTui } from '../host-sessions/fake-screens.ts'
import type { Tmux } from '../host-sessions/tmux.ts'
import type { FakeRecords } from './fake-records.ts'
import { FAKE_MODELS, FakeTalk, nameOf, type FakeAsk } from './fake-talk.ts'
import { KimiRecords } from './records.ts'
import { MODE_NAMES } from './screen.ts'
import { KimiWindows, type KimiWindowsOptions } from './windows.ts'

const WIDE = 100
const rule = ` ${'─'.repeat(WIDE)}`
const MODES = ['manual', 'yolo', 'auto'] as const

type List = { kind: 'modes'; at: number } | { kind: 'models'; find: string; at: number; level: number } | { kind: 'odd' }

/** Where somebody is with its questions. */
interface Form {
  ask: FakeAsk
  tab: number
  picked: Set<number>[]
  words: string[]
  writing: boolean
}

/**
 * Scripted stand-in for Kimi Code in a tmux window: it draws the same screen, takes the same keys and writes down the
 * same record. What it answers is in `FakeTalk`. "odd" shows a list nobody knows.
 */
export class FakeKimiTui implements FakeTui {
  over = false
  talk: FakeTalk
  held: string[]
  private readonly records: FakeRecords
  private readonly cwd: string
  private readonly delay: number
  private readonly pid: number
  private draft = ''
  private list: List | null = null
  private form: Form | null = null
  private told: string[] = []

  constructor(typed: string, records: FakeRecords, cwd: string, delay: number, pid: number) {
    this.records = records
    this.cwd = cwd
    this.delay = delay
    this.pid = pid
    const id = / -S '?([\w-]+)/.exec(typed)?.[1] ?? records.create(cwd)
    this.held = [id]
    this.talk = new FakeTalk(id, records, delay)
    records.open(id, pid, true)
    const model = / -m '?([^\s']+)/.exec(typed)?.[1]
    const mode = / --(yolo|auto|plan)\b/.exec(typed)?.[1]
    this.talk.set({ ...(model && model !== this.talk.model ? { model } : {}), ...(mode === 'plan' ? { plan_mode: true } : mode ? { permission_mode: mode as 'yolo' } : {}) })
  }

  /** /new: another conversation. */
  another(id = this.records.create(this.cwd)): void {
    this.records.open(this.held.at(-1)!, this.pid, false)
    this.held.push(id)
    this.records.open(id, this.pid, true)
    this.talk = new FakeTalk(id, this.records, this.delay)
    this.told = []
  }

  quit(): void {
    this.talk.halt()
    this.records.open(this.held.at(-1)!, this.pid, false)
    this.over = true
  }

  // ---- what it shows ----

  private models(): typeof FAKE_MODELS {
    const { find } = this.list as Extract<List, { kind: 'models' }>
    return FAKE_MODELS.filter((m) => m.display_name!.toLowerCase().includes(find.toLowerCase()))
  }

  private status(): string {
    const { permission, planning, model, effort } = this.talk
    const asks = permission === 'manual' ? '' : `${MODE_NAMES[permission]} `
    return ` ${asks}${planning ? 'plan ' : ''} ${nameOf(model)} thinking: ${effort}  …/${path.basename(this.cwd)}`
  }

  private panel(): string[] | null {
    const { list, form } = this
    if (list?.kind === 'odd') return ['  Saved views', '  ↑↓ navigate', '   ❯ Everything', '     Mine']
    if (list?.kind === 'modes') return ['  Select permission mode', '  ↑↓ navigate · Enter select · Esc cancel', '', ...MODES.flatMap((m, i) => [`   ${i === list.at ? '❯' : ' '} ${MODE_NAMES[m]}${m === this.talk.permission ? ' ← current' : ''}`, '     What it means.'])]
    if (list?.kind === 'models') {
      const all = this.models()
      const levels = all[list.at]?.support_efforts
      return [
        '  Select a model (type to search)', '  ↑↓ navigate · Enter select · Alt+S session-only · Esc cancel', ...(list.find ? [`  Search: ${list.find}`] : []), '',
        ...all.map((m, i) => `   ${i === list.at ? '❯' : ' '} ${m.display_name}  Kimi${m.model === this.talk.model ? ' ← current' : ''}`), '',
        ...(levels ? ['  Thinking', `  ${levels.map((l, i) => (i === list.level ? `[ ${l[0].toUpperCase()}${l.slice(1)} ]` : `${l[0].toUpperCase()}${l.slice(1)}`)).join('  ')}`] : []),
      ]
    }
    if (form && 'questions' in form.ask.request) {
      const { questions } = form.ask.request
      const tabs = questions.map((q, i) => `${this.answered(form, i) ? '(✓)' : i === form.tab ? '' : '(○)'} ${q.header}`.trim()).join('   ')
      if (form.tab === questions.length) return ['  question', `  ${tabs}   Submit `, '  Ready to submit your answers?', '   → [1] Submit', '     [2] Cancel', '   ↑↓ select  1-2 / ↵ choose  ←/→/tab switch  esc cancel']
      const q = questions[form.tab]
      const box = (n: number) => (q.multiSelect ? `[${form.picked[form.tab].has(n) ? '✓' : ' '}]` : `[${n + 1}]`)
      return [
        '  question', `  ${tabs}   Submit `, `  ? ${q.question}`, ...(form.writing ? ['    Type your answer, then press Enter to save.'] : []),
        ...q.options.flatMap((o, n) => [`   ${n === 0 && !form.writing ? '→' : ' '} ${box(n)} ${o.label}`, ...(o.description ? [`         ${o.description}`] : [])]),
        `     ${box(q.options.length)} Other${form.writing || form.words[form.tab] ? `: ${form.words[form.tab]}` : ''}`,
        form.writing ? '   type answer  ↵ save  tab switch  esc cancel' : '   ↑↓ select  1-4 / ↵ choose  ←/→/tab switch  esc cancel',
      ]
    }
    const [ask] = this.talk.asks
    if (!ask || !('display' in ask.request)) return null
    const { display } = ask.request
    if (display.kind === 'plan_review') {
      const options = (display.options as { label: string }[] | undefined) ?? [{ label: 'Approve' }]
      return ['  ▶ Ready to build with this plan?', ...String(display.plan).split('\n').map((l) => `  ${l}`), '', ...[...options.map((o) => o.label), 'Reject', 'Revise'].map((o, i) => `   ${i ? ' ' : '▶'} ${i + 1}. ${o}`), '', '   ↑/↓ select · 1/2/3 choose · ↵ confirm']
    }
    const about = display.kind === 'command' ? [`  $ ${String(display.command)}`] : [`  +1 -1 ${path.resolve(this.cwd, String(display.path))}`, '     1 - replicas: 2', '     1 + replicas: 3']
    return [display.kind === 'command' ? '  ▶ Run this command?' : '  ▶ Apply these edits?', ...about, '', '  ▶ 1. Approve once', '    2. Approve for this session', '    3. Reject', '    4. Reject with feedback', '', '  ↑/↓ select · 1/2/3/4 choose · ↵ confirm']
  }

  screen(): string {
    this.begin()
    const said = [...this.talk.shown, ...this.told].flatMap((t) => t.split('\n').map((l) => ` ${l}`))
    const panel = this.panel()
    if (panel) return [...said, rule, ...panel, rule, this.status(), ''].join('\n')
    const { waiting, working } = this.talk
    const top = ` ╭${'─'.repeat(WIDE - 2)}╮`
    const box = (this.draft || '').split('\n').map((l, i) => ` │ ${i ? '  ' : '> '}${l}`.padEnd(WIDE) + '│')
    return [
      ...said, ...(working ? ['  ⠦ Working for 2s · Tip: ! to run a shell command'] : []),
      ...(waiting.length > 0 ? [rule, ...waiting.map((m) => `   ❯ ${m.text.split('\n')[0]}`), '   ↑ to edit · ctrl-s to steer immediately'] : []),
      top, ...box, top.replace('╭', '╰').replace('╮', '╯'), this.status(), `${' '.repeat(60)}context: 1% (1.2k/256k)`,
    ].join('\n')
  }

  // ---- what somebody presses ----

  /** Its questions have a panel of their own. */
  private begin(): void {
    const ask = this.talk.asks.find((a) => 'questions' in a.request)
    if (this.form?.ask === ask) return
    this.form = ask && 'questions' in ask.request ? { ask, tab: 0, picked: ask.request.questions.map(() => new Set<number>()), words: ask.request.questions.map(() => ''), writing: false } : null
  }

  private answered(f: Form, i: number): boolean {
    return f.picked[i].size > 0 || f.words[i] !== ''
  }

  paste(text: string): void {
    if (this.form?.writing) this.form.words[this.form.tab] += text
    else if (this.list?.kind === 'models') Object.assign(this.list, { find: this.list.find + text, at: 0 })
    else if (!this.panel()) this.draft += text
  }

  type(text: string): void {
    this.paste(text)
    this.key('Enter')
  }

  key(k: string): void {
    this.begin()
    if (this.list) return this.inList(this.list, k)
    if (this.form) return this.inForm(this.form, k)
    const [ask] = this.talk.asks
    if (ask) return this.inAsk(ask, k)
    if (k === 'Enter') this.enter()
    else if (k === 'C-u') this.draft = ''
    else if (k === 'Up' && !this.draft) this.draft = this.talk.waiting.pop()?.text ?? ''
    else if (k === 'Escape') this.talk.stop()
  }

  private inList(l: List, k: string): void {
    if (k === 'Escape') this.list = null
    else if (l.kind === 'modes') {
      if (k === 'Down') l.at = (l.at + 1) % MODES.length
      else if (k === 'Enter') {
        this.talk.set({ permission_mode: MODES[l.at] })
        this.list = null
      }
    } else if (l.kind === 'models') {
      const all = this.models()
      const levels = all[l.at]?.support_efforts ?? []
      if (k === 'Down') l.at = Math.min(l.at + 1, all.length - 1)
      else if (k === 'Right') l.level = Math.min(l.level + 1, levels.length - 1)
      else if (k === 'Left') l.level = Math.max(l.level - 1, 0)
      else if (k === 'M-s' && all[l.at]) {
        this.talk.set({ model: all[l.at].model, ...(levels[l.level] ? { thinking: levels[l.level] } : {}) })
        this.list = null
      }
    }
  }

  private inForm(f: Form, k: string): void {
    if (!('questions' in f.ask.request)) return
    const { questions } = f.ask.request
    const go = () => (f.tab = Math.min(f.tab + 1, questions.length))
    if (k === 'Escape') return f.ask.answer(null)
    if (f.tab === questions.length) {
      if (k === '1') f.ask.answer({ answers: Object.fromEntries(questions.map((q, i) => [q.question, [...[...f.picked[i]].sort().map((n) => q.options[n].label), f.words[i]].filter(Boolean).join(', ')])) })
      return
    }
    const q = questions[f.tab]
    if (f.writing) {
      if (k !== 'Enter') return
      f.writing = false
      if (!q.multiSelect) go()
    } else if (k === 'Tab') go()
    else if (/^\d$/.test(k)) {
      const n = Number(k) - 1
      if (n === q.options.length) f.writing = true
      else if (q.multiSelect) f.picked[f.tab].delete(n) || f.picked[f.tab].add(n)
      else {
        f.picked[f.tab] = new Set([n])
        go()
      }
    }
  }

  private inAsk(ask: FakeAsk, k: string): void {
    const plan = 'display' in ask.request && ask.request.display.kind === 'plan_review' ? ask.request.display : null
    if (k === 'Escape') return this.talk.stop()
    if (!/^\d$/.test(k)) return
    const n = Number(k) - 1
    const options = (plan?.options as { label: string }[] | undefined) ?? [{ label: 'Approve' }]
    if (plan) ask.answer(options[n] ? { decision: 'approved', selectedLabel: options[n].label } : { decision: 'rejected' })
    else ask.answer(n < 2 ? { decision: 'approved', ...(n === 1 ? { scope: 'session' } : {}) } : { decision: 'rejected' })
  }

  private enter(): void {
    const text = this.draft.trim()
    this.draft = ''
    if (!text) return
    const [name, ...rest] = text.split(/\s+/)
    const args = rest.join(' ')
    if (name === '/permission') this.list = { kind: 'modes', at: MODES.indexOf(this.talk.permission) }
    else if (name === '/model') this.list = { kind: 'models', find: '', at: 0, level: 0 }
    else if (name === '/plan') this.talk.set({ plan_mode: args !== 'off' })
    else if (name === '/new') this.another()
    else if (name === '/exit') this.quit()
    else if (name === '/compact') void this.talk.compact()
    else if (name === '/goal') {
      if (args === 'cancel') this.talk.set({ goal_control: 'cancel' })
      else {
        this.talk.set({ goal_objective: args })
        this.talk.say({ id: `msg_${Date.now()}`, text: args })
      }
    } else if (text === 'odd') this.list = { kind: 'odd' }
    else this.talk.say({ id: `msg_${this.talk.id.slice(-4)}_${Date.now()}`, text })
  }
}

export interface FakeKimiWindows {
  windows: KimiWindows
  tmux: Tmux
  tui: (id: string) => FakeKimiTui | undefined
  /** what a SparkMan that was started anew has */
  again: () => KimiWindows
  byHand: (session: string, cwd: string) => FakeKimiTui
  quit: () => void
}

/** A tmux whose windows know nothing but Kimi. */
export function createFakeKimiWindows(records: FakeRecords, opts: { delayMs?: number } & Partial<KimiWindowsOptions> = {}): FakeKimiWindows {
  const { delayMs = 0, ...more } = opts
  const { tmux, program, end, on, byHand, quit, all } = createFakeScreens('kimi-code', (typed, cwd, pid) => (/(?:^| )kimi(?: |$)/.test(typed) ? new FakeKimiTui(typed, records, cwd, delayMs, pid) : null))
  const again = () => new KimiWindows({ records: new KimiRecords(records.home, 100), tmux, program, end, on: (pid) => on(pid)?.held.at(-1) ?? null, freshMs: 100, tickMs: 20, everyMs: 60, typeMs: 10, ...more })
  return { tmux, again, windows: again(), byHand: (session, cwd) => byHand(session, cwd, 'kimi'), tui: (id) => all().find((t) => t.held.includes(id)), quit }
}
