import type { GrokMode } from '../../src/host-sessions/protocol.ts'
import { BusyError } from '../host-sessions/host-session.ts'
import type { Picked } from '../host-sessions/picks.ts'
import { squeeze, TuiWindow, typeable, type TuiOptions } from '../host-sessions/tui.ts'
import { Follower, type GrokRecord, type Item, type Snapshot } from './record.ts'
import { readGrokScreen, type GrokScreen, type ScreenAsk } from './screen.ts'

export interface GrokWindowOptions extends TuiOptions {
  /** Grok's record of the conversation, and the time up to which it is known already */
  record: GrokRecord
  after: number
}

export interface GrokWindowEvents {
  /** what happened since the last look, how things are now, and the time up to which that goes */
  items: (items: Item[], now: Snapshot | null, place: number) => void
  screen: (s: GrokScreen) => void
  /** Grok isn't in it any more */
  end: () => void
}

type Box = Extract<GrokScreen, { kind: 'box' }>

const PASTED = /\[Pasted: \d+ lines?\]/

const isBox = (s: GrokScreen): s is Box => s.kind === 'box'
const isAsk = (s: GrokScreen): s is ScreenAsk => s.kind === 'ask'
const busy = (s: GrokScreen) => s.kind === 'ask' || s.working

/** A tmux window with Grok Build in it: what was said there, what it shows, and typing into it the way a person would. */
export class GrokWindow extends TuiWindow<GrokScreen> {
  private readonly on: GrokWindowEvents
  private readonly follower: Follower

  constructor(opts: GrokWindowOptions, on: GrokWindowEvents) {
    super(opts, { program: 'Grok', tag: 'grok', pasted: PASTED })
    this.on = on
    this.follower = new Follower(opts.record, opts.after)
    this.look()
  }

  protected see(ansi: string): GrokScreen {
    return readGrokScreen(ansi)
  }

  protected read(): void {
    this.tell(this.follower.next())
  }

  private tell(items: Item[]): void {
    if (items.length > 0 || this.follower.snapshot) this.on.items(items, this.follower.snapshot, this.follower.place)
  }

  protected shown(s: GrokScreen): void {
    this.on.screen(s)
  }

  protected ended(): void {
    this.on.end()
  }

  private deaf(what: string): BusyError {
    return new BusyError(`${this.name} didn’t react. ${what}`)
  }

  /** The keys go to its message box: somebody can have gone up into the conversation. */
  protected override async box(): Promise<void> {
    await super.box()
    const s = await this.screen()
    if (s?.kind !== 'box' || !s.away) return
    await this.key('Space')
    if (!(await this.until((x) => x.kind === 'box' && x.away !== true, 1000))) throw this.deaf('Click into its message box.')
  }

  /** Writes a message into the box and sends it. The path of a picture, pasted by itself, becomes that picture. */
  override send(message: string, pictures: string[] = []): Promise<void> {
    return this.do(async () => {
      await this.box()
      for (const [n, file] of pictures.entries()) {
        await this.put(file)
        const there = await this.until((s) => s.kind === 'box' && (s.draft.match(/\[Image #\d+\]/g)?.length ?? 0) > n)
        if (!there) throw new BusyError(`A picture didn’t get into ${this.name}. Look there before you send it again.`)
      }
      if (message.trim()) return this.enter(pictures.length > 0 ? ` ${message}` : message)
      await this.key('Enter')
      if (!(await this.until((s) => s.kind !== 'box' || !s.draft))) throw new BusyError(`The message is in ${this.name}, but it wasn’t sent. Press Enter there.`)
    })
  }

  /** Arrow up goes to the messages that wait, the last one first, where x deletes one; how many went. */
  private async lift(most: number): Promise<number> {
    let n = 0
    for (; n < most; n++) {
      const before = await this.until(isBox, 1000)
      if (!before || before.queued === 0) break
      if (!before.picking) {
        await this.key('Up')
        if (!(await this.until((s) => s.kind === 'box' && s.picking === true, 1000))) break
      }
      await this.key('x')
      if (!(await this.until((s) => s.kind === 'box' && s.queued < before.queued, 1000))) break
    }
    return n
  }

  /** Ctrl+C. `queued`: how many messages of this page wait there, which it would go on with. */
  stop(queued: number): Promise<void> {
    return this.do(async () => {
      const before = await this.screen()
      if (!before || !busy(before)) return
      if (before.kind === 'ask' && before.plan) return this.quitPlan(before)
      if (queued > 0 && before.kind === 'box' && !before.draft) await this.lift(queued)
      for (let i = 0; i < 2; i++) {
        // twice in a row it would close itself
        const now = await this.screen()
        if (!now || !busy(now)) return
        await this.key('C-c')
        const s = await this.until((x) => !busy(x) || (x.kind !== 'box' && /Continue to run/.test(x.text + (x.kind === 'ask' ? x.options.map((o) => o.label).join() : ''))), 2500)
        // with subagents at work it asks about those first: they go on
        if (s && busy(s)) {
          await this.key('Enter')
          if (await this.until((x) => !busy(x), 2500)) return
        } else if (s) return
      }
      throw this.deaf('Press Ctrl+C there.')
    })
  }

  /** Takes back as many messages as this page has waiting there; how many came. */
  takeBack(waiting: number): Promise<number> {
    return this.do(async () => {
      this.read()
      const s = await this.until(isBox, 1000)
      if (!s) throw new BusyError(`${this.name} shows something that has to be answered or closed first.`)
      return this.lift(waiting)
    })
  }

  /** A command that moves its running one to the background. */
  toBackground(): Promise<boolean> {
    return this.do(async () => {
      const s = await this.screen()
      if (s?.kind !== 'box' || !s.working || s.draft) return false
      await this.key('C-b')
      return true
    })
  }

  /**
   * Its commands switch at once, in the middle of a turn, too. Shift+Tab goes from planning and answering on to the next
   * one; not from the others, where it would go through the one that never asks.
   */
  setMode(mode: GrokMode): Promise<void> {
    return this.do(async () => {
      for (let i = 0; i < 6; i++) {
        const s = await this.until((x) => x.kind === 'box' && x.settings !== undefined, 1000)
        if (s?.kind !== 'box' || !s.settings) throw new BusyError(`${this.name} shows something that has to be answered or closed first.`)
        const { mode: was, behind } = s.settings
        if (was === mode) return this.on.screen(s)
        // from planning on to answering it goes only with nothing else behind it
        if (mode === 'ask' && behind !== 'default') await this.type(`/${behind}`)
        else if (mode === 'plan' || (mode === 'ask' && was !== 'plan')) await this.type('/plan')
        else if (was === 'plan' || was === 'ask') await this.key('BTab')
        else await this.type(mode === 'always-approve' || (mode === 'default' && was === 'always-approve') ? '/always-approve' : '/auto-review')
        if (!(await this.until((x) => x.settings !== undefined && (x.settings.mode !== was || x.settings.behind !== behind)))) break
      }
      throw this.deaf('Change the mode there with Shift+Tab.')
    })
  }

  /** What it asks right now, with the keys going there. */
  private async asking(id: string | null): Promise<ScreenAsk> {
    let s = await this.until(isAsk, 1500)
    if (!s) throw new BusyError(`${this.name} doesn’t ask this any more.`)
    if (id !== null && s.id !== id) throw new BusyError(`${this.name} asks something else by now.`)
    if (s.away) {
      await this.key('Tab')
      s = await this.until((x): x is ScreenAsk => x.kind === 'ask' && !x.away, 1500)
      if (!s) throw this.deaf('Answer it there.')
    }
    return s
  }

  /** Picks an answer by its name, or presses a key where it has no list of them. */
  press(id: string, pick: RegExp | string): Promise<void> {
    return this.do(async () => {
      const s = await this.asking(id)
      const key = typeof pick === 'string' ? pick : s.options.find((o) => o.key && pick.test(o.label))?.key
      if (!key) throw new BusyError(`${this.name} doesn’t offer this answer. Answer it there.`)
      await this.key(key)
      // the next thing it asks can look the same: then it has written down more
      let more: Item[] = []
      const over = await this.until((x) => x.kind !== 'ask' || x.id !== id || (more = this.follower.next()).length > 0)
      if (more.length > 0) this.tell(more)
      if (!over) throw this.deaf('Answer it there.')
    })
  }

  /** It gives up its plan, and goes on planning: Ctrl+C does nothing here. */
  private async quitPlan(s: ScreenAsk): Promise<void> {
    await this.asking(s.id)
    await this.key('q')
    if (!(await this.until(isBox))) throw this.deaf('Press q there.')
    await this.type('/plan')
  }

  /** Says what its plan should be like instead. */
  changePlan(id: string, how: string): Promise<void> {
    return this.do(async () => {
      const s = await this.asking(id)
      if (s.draft) throw new BusyError(`There is a half-written message in ${this.name}. Send or clear it there first.`)
      await this.key('s')
      if (!(await this.until((x) => x.kind === 'ask' && x.away))) throw this.deaf('Answer it there.')
      const text = typeable(how).trim()
      await this.put(text)
      const end = squeeze(text).slice(-24)
      if (!(await this.until((x) => x.kind === 'ask' && !!x.draft && (PASTED.test(x.draft) || squeeze(x.draft).endsWith(end))))) throw this.deaf('Answer it there.')
      await this.key('Enter')
      if (!(await this.until((x) => x.kind !== 'ask' || !x.draft))) throw this.deaf('Press Enter there.')
    })
  }

  /** Answers its questions, from the one on the screen on; `answers` has one for each. */
  fill(answers: Picked[]): Promise<void> {
    return this.do(async () => {
      const lost = () => new BusyError(`${this.name} shows something else by now. Look there.`)
      const asks = (s: GrokScreen): s is ScreenAsk => s.kind === 'ask' && s.question !== undefined
      let s = await this.asking(null)
      for (;;) {
        if (!s.question || s.question.of !== answers.length) throw lost()
        const { at, of } = s.question
        const { id } = s
        const { options, words } = answers[at - 1]
        const own = s.options.find((o) => o.key === 'z')
        const several = s.options.some((o) => o.checked !== undefined)
        const keys = options.map((n) => s.options[n]).filter((o) => o && o !== own).map((o) => o.key)
        if (several) {
          for (const o of s.options) {
            const on = keys.includes(o.key)
            if (o === own || o.checked === on) continue
            await this.key(o.key)
            if (!(await this.until((x) => asks(x) && x.options.find((y) => y.key === o.key)?.checked === on))) throw lost()
          }
        }
        if (words) {
          if (!own) throw lost()
          await this.key('z')
          if (!(await this.until((x) => asks(x) && x.question?.writing === true))) throw lost()
          const text = typeable(words.replace(/\s+/g, ' ')).trim()
          await this.put(text)
          if (!(await this.until((x) => asks(x) && squeeze(x.options.map((o) => o.label).join(' ')).includes(squeeze(text).slice(0, 24))))) throw lost()
          await this.key('Enter')
        } else if (several) await this.key('Enter')
        else if (keys[0]) await this.key(keys[0])
        else throw lost()
        const over = (x: GrokScreen) => !asks(x) || x.id !== id
        let next = await this.until(over, 1500)
        if (!next && several && words) {
          // the first one was for the words
          await this.key('Enter')
          next = await this.until(over)
        }
        if (!next) throw lost()
        if (at === of || !asks(next)) return
        s = next
      }
    })
  }

  /** Shift+X, for all of its questions. */
  skip(): Promise<void> {
    return this.do(async () => {
      const { id } = await this.asking(null)
      await this.key('X')
      if (!(await this.until((x) => x.kind !== 'ask' || x.id !== id))) throw this.deaf('Answer it there.')
    })
  }
}
