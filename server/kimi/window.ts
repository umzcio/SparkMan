import type { Effort, KimiMode } from '../../src/host-sessions/protocol.ts'
import { BusyError } from '../host-sessions/host-session.ts'
import type { Picked } from '../host-sessions/picks.ts'
import { LineTail } from '../host-sessions/tail.ts'
import { squeeze, TuiWindow, typeable, type TuiOptions } from '../host-sessions/tui.ts'
import { MODE_NAMES, readKimiScreen, type KimiScreen, type ScreenAsk } from './screen.ts'
import type { WireLine } from './types.ts'

export interface KimiWindowOptions extends TuiOptions {
  /** Kimi's record of the conversation, and how many of its lines are known already */
  log: string
  after: number
}

export interface KimiWindowEvents {
  line: (l: WireLine) => void
  /** all that was written down by now is read */
  screen: (s: KimiScreen) => void
  /** Kimi isn't in it any more */
  end: () => void
}

type Asks = Extract<KimiScreen, { kind: 'ask' }>
type Box = Extract<KimiScreen, { kind: 'box' }>
type Models = Extract<KimiScreen, { kind: 'models' }>

/** A tmux window with Kimi Code in it: what was said there, what it shows, and typing into it the way a person would. */
export class KimiWindow extends TuiWindow<KimiScreen> {
  private readonly on: KimiWindowEvents
  private readonly log: LineTail<WireLine>

  constructor(opts: KimiWindowOptions, on: KimiWindowEvents) {
    super(opts, { program: 'Kimi', tag: 'kimi', pasted: /\[paste #\d+/ })
    this.on = on
    this.log = new LineTail(opts.log, opts.after)
    this.look()
  }

  protected see(ansi: string): KimiScreen {
    return readKimiScreen(ansi)
  }

  protected read(): void {
    for (const l of this.log.next()) this.on.line(l)
  }

  protected shown(s: KimiScreen): void {
    this.on.screen(s)
  }

  protected ended(): void {
    this.on.end()
  }

  private deaf(what: string): BusyError {
    return new BusyError(`${this.name} didn’t react. ${what}`)
  }

  private readonly isBox = (s: KimiScreen): s is Box => s.kind === 'box'
  private readonly isAsk = (s: KimiScreen): s is ScreenAsk => s.kind === 'ask'

  /** Arrow up brings the last message that waits back into the box, where it is cleared. */
  private async lift(most: number): Promise<number> {
    let n = 0
    for (; n < most; n++) {
      const before = await this.until(this.isBox, 1000)
      if (!before || before.queued === 0) break
      await this.key('Up')
      if (!(await this.until((x) => x.kind === 'box' && x.draft !== '', 800))) break
      if (!(await this.clear())) throw new BusyError(`What waited is in the message box in ${this.name} now. Go on with it there.`)
    }
    return n
  }

  /** Esc. `queued`: how many messages of this page wait there, which it would go on with. */
  stop(queued: number): Promise<void> {
    return this.do(async () => {
      const busy = (s: KimiScreen) => s.kind === 'ask' || s.working
      const before = await this.screen()
      if (!before || !busy(before)) return
      if (queued > 0 && before.kind === 'box' && !before.draft) await this.lift(queued)
      for (let i = 0; i < 3; i++) {
        await this.key('Escape')
        if (await this.until((s) => !busy(s), 1500)) return
      }
      throw this.deaf('Press Esc there.')
    })
  }

  /** Takes back as many messages as this page has waiting there; how many came. */
  takeBack(waiting: number): Promise<number> {
    return this.do(async () => {
      this.read()
      await this.box()
      return this.lift(waiting)
    })
  }

  setMode(mode: KimiMode): Promise<void> {
    return this.do(async () => {
      await this.box()
      const now = await this.until((s) => s.settings !== undefined, 1000)
      if (!now?.settings) throw new BusyError(`${this.name} doesn’t show which mode it is in. Change it there.`)
      const { settings } = now
      if (settings.mode === mode) return this.on.screen(now)
      if (mode === 'plan' || settings.mode === 'plan') {
        await this.type(`/plan ${mode === 'plan' ? 'on' : 'off'}`)
        if (!(await this.until((s) => (s.settings?.mode === 'plan') === (mode === 'plan')))) throw this.deaf('Change the mode there.')
      }
      if (mode !== 'plan' && settings.asksBy !== mode) {
        await this.type('/permission')
        // it stands on the one it is in
        for (let i = 0; ; i++) {
          const s = await this.until((x) => x.kind === 'modes', 2000)
          if (s?.kind !== 'modes' || i > 5) throw this.deaf('Change the mode there.')
          if (s.at === MODE_NAMES[mode]) break
          await this.key('Down')
          await this.until((x) => x.kind === 'modes' && x.at !== s.at, 1000)
        }
        await this.key('Enter')
        if (!(await this.until((s) => s.kind === 'box' && s.settings?.mode === mode))) throw this.deaf('Change the mode there.')
      }
    })
  }

  /** Alt+S in its list of models: for this session only, not as what new ones start with. */
  setModel(name: string, effort: Effort | undefined): Promise<void> {
    return this.do(async () => {
      await this.type('/model')
      const isList = (s: KimiScreen): s is Models => s.kind === 'models'
      const lost = async () => {
        // Esc clears what was searched for first
        for (let i = 0; i < 3 && isList((await this.screen()) ?? ({ kind: 'box' } as KimiScreen)); i++) {
          await this.key('Escape')
          await this.until((s) => !isList(s), 500)
        }
        return new BusyError(`The model couldn’t be changed in ${this.name}. Change it there with /model.`)
      }
      if (!(await this.until(isList))) throw await lost()
      await this.put(name)
      const there = (s: Models) => s.at === name || (s.at ?? '').startsWith(`${name}  `)
      let s = await this.until((x): x is Models => isList(x) && /^Search: \S/m.test(x.text) && x.at !== null, 2000)
      for (let i = 0; s && !there(s) && i < 30; i++) {
        const was = s.at
        await this.key('Down')
        s = await this.until((x): x is Models => isList(x) && x.at !== was, 800)
      }
      if (!s || !there(s)) throw await lost()
      const wanted = effort ? s.levels.findIndex((l) => l.toLowerCase() === effort) : -1
      if (wanted >= 0) {
        for (let i = 0; s && s.level?.toLowerCase() !== effort && i < 8; i++) {
          const { level, levels }: Models = s
          await this.key(levels.indexOf(level ?? '') < wanted ? 'Right' : 'Left')
          s = await this.until((x): x is Models => isList(x) && x.level !== level, 800)
        }
        if (s?.level?.toLowerCase() !== effort) throw await lost()
      }
      await this.key('M-s')
      if (!(await this.until((x) => x.kind === 'box'))) throw await lost()
    })
  }

  /** What it asks right now, if that is about `about`: a command, a path. Several can wait, and only the first is on the screen. */
  private async asking(about: string | null): Promise<Asks> {
    const s = await this.until(this.isAsk, 1500)
    if (!s) throw new BusyError(`${this.name} doesn’t ask this any more.`)
    if (about !== null && !squeeze(s.text).includes(squeeze(about).slice(0, 40))) throw new BusyError(`${this.name} asks something else first.`)
    return s
  }

  /** Picks an answer by its name. */
  press(about: string | null, label: RegExp): Promise<void> {
    return this.do(async () => {
      const s = await this.asking(about)
      const o = s.options.find((x) => label.test(x.label))
      if (!o) throw new BusyError(`${this.name} doesn’t offer this answer. Answer it there.`)
      await this.key(o.key)
      // the next thing it asks can look the same: then it has written down more
      let more: WireLine[] = []
      const over = await this.until((x) => x.kind !== 'ask' || x.id !== s.id || (more = this.log.next()).length > 0)
      more.forEach((l) => this.on.line(l))
      if (!over) throw this.deaf('Answer it there.')
    })
  }

  /** Answers its questions, all of which are on one panel, one after the other; `answers` has one for each. */
  fill(question: string, answers: Picked[]): Promise<void> {
    return this.do(async () => {
      const lost = () => new BusyError(`${this.name} shows something else by now. Look there.`)
      const first = await this.asking(question)
      if (first.question?.done.length !== answers.length) throw lost()
      // somebody can have begun with it there: it stands on one of them, and Tab goes on to the next
      for (const [n, { options, words }] of answers.entries()) {
        const s = await this.until(this.isAsk, 1000)
        if (!s?.question || s.question.review) throw lost()
        const several = s.options.some((o) => o.checked !== undefined)
        const own = s.options.at(-1)!
        const wanted = options.map((i) => s.options[i]?.key).filter((k) => k !== undefined && k !== own.key)
        const at = s.id
        if (several) {
          for (const o of s.options.slice(0, -1)) {
            const on = wanted.includes(o.key)
            if (o.checked === on) continue
            await this.key(o.key)
            if (!(await this.until((x) => x.kind === 'ask' && x.options.find((y) => y.key === o.key)?.checked === on))) throw lost()
          }
        }
        if (words) {
          await this.key(own.key)
          if (!(await this.until((x) => x.kind === 'ask' && x.question?.writing === true))) throw lost()
          const text = typeable(words.replace(/\s+/g, ' ')).trim()
          await this.put(text)
          if (!(await this.until((x) => x.kind === 'ask' && squeeze([x.text, ...x.options.map((o) => o.label)].join(' ')).includes(squeeze(text).slice(0, 24))))) throw lost()
          await this.key('Enter')
          if (!(await this.until((x) => x.kind !== 'ask' || !x.question?.writing))) throw lost()
        } else if (!several) {
          if (!wanted[0]) throw lost()
          await this.key(wanted[0])
        }
        // the one with several answers doesn't go on by itself
        if (several) await this.key('Tab')
        const last = n === answers.length - 1
        if (!(await this.until((x) => x.kind !== 'ask' || (last ? x.question?.review === true : x.id !== at && !x.question?.writing)))) throw lost()
      }
      const review = await this.screen()
      if (review?.kind !== 'ask') return
      if (!review.question?.review) throw lost()
      await this.key('1')
      if (!(await this.until((x) => x.kind !== 'ask' || !x.question?.review))) throw lost()
    })
  }

  /** Esc, for all of its questions. */
  skip(question: string): Promise<void> {
    return this.do(async () => {
      const s = await this.asking(question)
      await this.key('Escape')
      if (!(await this.until((x) => x.kind !== 'ask' || x.id !== s.id))) throw this.deaf('Answer it there.')
    })
  }
}
