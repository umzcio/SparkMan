import type { AntigravityMode } from '../../src/host-sessions/protocol.ts'
import { BusyError } from '../host-sessions/host-session.ts'
import type { Picked } from '../host-sessions/picks.ts'
import { squeeze, TuiWindow, typeable, type TuiOptions } from '../host-sessions/tui.ts'
import { LogTail, type LogLine } from './log.ts'
import { readAgyScreen, type AgyScreen, type ScreenAsk } from './screen.ts'

export interface AgyWindowOptions extends TuiOptions {
  /** Antigravity's record of the conversation, and how many of its lines are known already */
  log: string
  after: number
}

export interface AgyWindowEvents {
  line: (l: LogLine) => void
  screen: (s: AgyScreen) => void
  /** Antigravity isn't in it any more */
  end: () => void
}

/** A tmux window with the Antigravity CLI in it: what was said there, what it shows, and typing into it the way a person would. */
export class AgyWindow extends TuiWindow<AgyScreen> {
  private readonly on: AgyWindowEvents
  private readonly log: LogTail

  constructor(opts: AgyWindowOptions, on: AgyWindowEvents) {
    super(opts, { program: 'Antigravity', tag: 'agy', pasted: /\[Pasted text #\d+/ })
    this.on = on
    this.log = new LogTail(opts.log, opts.after)
    this.look()
  }

  protected see(ansi: string): AgyScreen {
    return readAgyScreen(ansi)
  }

  protected read(): void {
    for (const l of this.log.next()) this.on.line(l)
  }

  protected shown(s: AgyScreen): void {
    this.on.screen(s)
  }

  protected ended(): void {
    this.on.end()
  }

  /** Esc. The messages that waited are in its box then: `queued` ones of this page are taken out. */
  stop(queued: boolean): Promise<void> {
    return this.do(async () => {
      const busy = (s: AgyScreen) => s.kind === 'ask' || s.working
      const before = await this.screen()
      if (!before || !busy(before)) return
      const draft = before.kind === 'box' && before.draft !== ''
      // the first one can close a hint instead
      for (let i = 0; i < 3; i++) {
        await this.key('Escape')
        if (!(await this.until((s) => !busy(s), 1500))) continue
        if (queued && !draft) await this.clear()
        return
      }
      throw new BusyError(`${this.name} didn’t react. Press Esc there.`)
    })
  }

  /** Arrow up brings the messages that wait back into the box, where they are cleared. */
  takeBack(first: string): Promise<boolean> {
    return this.do(async () => {
      this.read()
      await this.box()
      await this.key('Up')
      const start = squeeze(first).slice(0, 24)
      const s = await this.until((x) => x.kind === 'box' && x.draft !== '', 800)
      if (s?.kind !== 'box') return false
      const came = s.working && squeeze(s.draft).startsWith(start)
      if (!(await this.clear())) throw new BusyError(`What waited is in the message box in ${this.name} now. Go on with it there.`)
      return came
    })
  }

  /** Shift+Tab until it is in that mode. While it asks about an edit, the same key would approve it. */
  setMode(mode: AntigravityMode): Promise<void> {
    return this.do(async () => {
      for (let i = 0; i < 4; i++) {
        const s = await this.until((x) => x.kind === 'box', 1000)
        if (s?.kind !== 'box') throw new BusyError(`${this.name} shows something that has to be answered or closed first.`)
        if (!s.settings) throw new BusyError(`${this.name} is too narrow to show which mode it is in. Change it there with Shift+Tab.`)
        const was = s.settings.mode
        if (was === mode) return this.on.screen(s)
        await this.key('BTab')
        if (!(await this.until((x) => x.settings !== undefined && x.settings.mode !== was))) break
      }
      throw new BusyError(`The mode couldn’t be changed: ${this.name} didn’t react.`)
    })
  }

  private async still(id: string): Promise<ScreenAsk> {
    const s = await this.screen()
    if (s?.kind !== 'ask' || s.id !== id) throw new BusyError(`${this.name} shows something else by now.`)
    return s
  }

  /** Picks an option of what `id` was given for, if that is still on the screen. */
  press(id: string, key: string): Promise<void> {
    return this.do(async () => {
      await this.still(id)
      await this.key(key)
      // the next thing it asks can look the same: then it has written down more
      let more: LogLine[] = []
      const over = await this.until((s) => s.kind !== 'ask' || s.id !== id || (more = this.log.next()).length > 0)
      more.forEach((l) => this.on.line(l))
      if (!over) throw new BusyError(`${this.name} didn’t react. Answer it there.`)
    })
  }

  /** Answers its questions from the one on the screen on; `answers` has one for each. */
  fill(answers: Picked[]): Promise<void> {
    return this.do(async () => {
      const lost = () => new BusyError(`${this.name} shows something else by now. Look there.`)
      const asks = (s: AgyScreen): s is ScreenAsk => s.kind === 'ask' && s.question !== undefined
      let s = await this.until(asks, 1000)
      for (;;) {
        if (!s?.question || s.question.of !== answers.length) throw lost()
        const { at, of } = s.question
        const { options, words } = answers[at - 1]
        const several = s.options.some((o) => o.checked !== undefined)
        // the last one is for words of one's own
        const own = s.options.at(-1)!
        const wanted = options.map((n) => s!.options[n]).filter((o) => o && o !== own)
        if (several) {
          for (const o of s.options.slice(0, -1)) {
            const on = wanted.includes(o)
            if (o.checked === on) continue
            await this.key(o.key)
            if (!(await this.until((x) => asks(x) && x.options.find((y) => y.key === o.key)?.checked === on))) throw lost()
          }
        }
        if (words) {
          await this.key(own.key)
          if (!(await this.until((x) => asks(x) && /Your answer:/.test(x.after)))) throw lost()
          const text = typeable(words.replace(/\s+/g, ' ')).trim()
          await this.put(text)
          if (!(await this.until((x) => asks(x) && squeeze(x.after).includes(squeeze(text).slice(0, 40))))) throw lost()
          await this.key('Enter')
        } else if (several) await this.key('Enter')
        else if (wanted[0]) await this.key(wanted[0].key)
        else throw lost()
        const next = await this.until((x) => !asks(x) || x.question!.at !== at)
        if (!next) throw lost()
        if (at === of || !asks(next)) return
        s = next
      }
    })
  }

  /** Esc, which skips a question, for all that are left. */
  skip(): Promise<void> {
    return this.do(async () => {
      const at = (s: AgyScreen | null) => (s?.kind === 'ask' ? s.question?.at : undefined)
      for (let now = at(await this.screen()), n = 0; now !== undefined; n++) {
        await this.key('Escape')
        const next = await this.until((s) => at(s) !== now, 2000)
        if (!next || n > 9) throw new BusyError(`${this.name} didn’t react. Answer it there.`)
        now = at(next)
      }
    })
  }
}
