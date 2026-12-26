import type { AntigravityMode } from '../../src/host-sessions/protocol.ts'
import { BusyError } from '../host-sessions/host-session.ts'
import { SHELL, type Tmux } from '../host-sessions/tmux.ts'
import { LogTail, type LogLine } from './log.ts'
import { readAgyScreen, type AgyScreen, type ScreenAsk } from './screen.ts'

export interface AgyWindowOptions {
  tmux: Tmux
  pane: string
  /** what the page calls it: "tmux notes" */
  name: string
  /** Antigravity's record of the conversation, and how many of its lines are known already */
  log: string
  after: number
  /** how often it is looked at */
  everyMs?: number
  /** how often while something is typed into it */
  tickMs?: number
}

export interface AgyWindowEvents {
  line: (l: LogLine) => void
  screen: (s: AgyScreen) => void
  /** Antigravity isn't in it any more */
  end: () => void
}

/** the answer to one of its questions: which options, by their place, and words of one's own */
export interface Picked {
  options: number[]
  words?: string
}

const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Letters and digits only: a window breaks lines anywhere. */
export const squeeze = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '')
/** Text only: a control character would be a key press, and a first `!` a command for the shell. */
const typeable = (s: string) =>
  s
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/^!/, ' !')
const PASTED = /\[Pasted text #\d+/

/** A tmux window with the Antigravity CLI in it: what was said there, what it shows, and typing into it the way a person would. */
export class AgyWindow {
  private readonly opts: AgyWindowOptions
  private readonly on: AgyWindowEvents
  private readonly log: LogTail
  private queue: Promise<unknown> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | null = null
  private over = false
  private missed = 0

  constructor(opts: AgyWindowOptions, on: AgyWindowEvents) {
    this.opts = opts
    this.on = on
    this.log = new LogTail(opts.log, opts.after)
    this.look()
  }

  get name(): string {
    return this.opts.name
  }

  close(): void {
    this.over = true
    if (this.timer) clearTimeout(this.timer)
  }

  /** One thing after the other: nothing is typed while something else is, or read in between. */
  private do<T>(what: () => Promise<T>): Promise<T> {
    const mine = this.queue.then(() => {
      if (this.over) throw new BusyError(`Antigravity isn’t open in ${this.name} any more.`)
      return what()
    })
    this.queue = mine.catch(() => undefined)
    return mine
  }

  private look(): void {
    this.do(() => this.poll())
      .catch((err: unknown) => this.over || console.warn(`[antigravity] ${this.name}: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        if (this.over) return
        this.timer = setTimeout(() => this.look(), this.opts.everyMs ?? 400)
        this.timer.unref()
      })
  }

  private async poll(): Promise<void> {
    const screen = await this.screen()
    if (this.over) return
    // what is on the screen has been written down before
    this.read()
    if (screen) {
      this.missed = 0
      return this.on.screen(screen)
    }
    // a tmux that is busy doesn't answer once
    if (++this.missed < 3) return
    this.close()
    this.on.end()
  }

  private read(): void {
    for (const l of this.log.next()) this.on.line(l)
  }

  /** What it shows; null when Antigravity isn't in it. */
  private async screen(): Promise<AgyScreen | null> {
    const { tmux, pane } = this.opts
    const program = await tmux(['display-message', '-p', '-t', pane, '#{pane_current_command}']).catch(() => '')
    if (!program || SHELL.test(program)) return null
    return readAgyScreen(await tmux(['capture-pane', '-p', '-e', '-t', pane]).catch(() => ''))
  }

  private async key(...keys: string[]): Promise<void> {
    const { tmux, pane } = this.opts
    // somebody scrolled back in it: keys would move around in there
    if ((await tmux(['display-message', '-p', '-t', pane, '#{pane_in_mode}']).catch(() => '')) === '1') await tmux(['send-keys', '-t', pane, '-X', 'cancel'])
    await tmux(['send-keys', '-t', pane, ...keys])
  }

  private async put(text: string): Promise<void> {
    const { tmux, pane } = this.opts
    const buffer = `sparkman-agy-${pane.slice(1)}`
    await tmux(['load-buffer', '-b', buffer, '-'], text)
    await tmux(['paste-buffer', '-p', '-d', '-b', buffer, '-t', pane])
  }

  /** Looks until `ok` says yes; null when it doesn't in time. */
  private async until<T extends AgyScreen>(ok: (s: AgyScreen) => s is T, ms?: number): Promise<T | null>
  private async until(ok: (s: AgyScreen) => boolean, ms?: number): Promise<AgyScreen | null>
  private async until(ok: (s: AgyScreen) => boolean, ms = 3000): Promise<AgyScreen | null> {
    for (const end = Date.now() + ms; ; await nap(this.opts.tickMs ?? 60)) {
      const s = await this.screen()
      if (!s) throw new BusyError(`Antigravity isn’t open in ${this.name} any more.`)
      if (ok(s)) return s
      if (Date.now() >= end) return null
    }
  }

  /** Its message box, with nothing in it. */
  private async box(): Promise<void> {
    const s = await this.until((x) => x.kind === 'box', 1500)
    if (s?.kind !== 'box') throw new BusyError(`${this.name} shows something that has to be answered or closed first.`)
    if (s.draft) throw new BusyError(`There is a half-written message in ${this.name}. Send or clear it there first.`)
  }

  /** Writes a message into the box and sends it. */
  send(message: string): Promise<void> {
    return this.do(async () => {
      await this.box()
      const text = typeable(message).trim()
      // the space closes the list that opens behind a command or a file name, so that Enter sends
      await this.put(`${text} `)
      const end = squeeze(text).slice(-24)
      const there = await this.until((s) => s.kind === 'box' && s.draft !== '' && (PASTED.test(s.draft) || squeeze(s.draft).endsWith(end)))
      if (!there) throw new BusyError(`The message didn’t get into ${this.name}. Look there before you send it again.`)
      await this.key('Enter')
      if (await this.until((s) => s.kind !== 'box' || s.draft === '')) return
      throw new BusyError(`The message is in ${this.name}, but it wasn’t sent. Press Enter there.`)
    })
  }

  /** Line by line, as far as it goes. */
  private async clear(): Promise<boolean> {
    for (let i = 0; i < 6; i++) {
      const s = await this.until((x) => x.kind === 'box', 500)
      if (s?.kind !== 'box') return false
      if (!s.draft) return true
      await this.key('-N', '20', 'C-u')
      if (await this.until((x) => x.kind === 'box' && !x.draft, 400)) return true
    }
    return false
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
