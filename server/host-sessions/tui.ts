import { BusyError } from './host-session.ts'
import { SHELL, type Tmux } from './tmux.ts'

export interface TuiOptions {
  tmux: Tmux
  pane: string
  /** what the page calls it: "tmux notes" */
  name: string
  /** how often it is looked at */
  everyMs?: number
  /** how often while something is typed into it */
  tickMs?: number
}

/** What a coding agent's window shows: `box`, its message box with the draft in it, or something else. */
export interface TuiScreen {
  kind: string
  draft?: string
}

const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Letters and digits only: a window breaks lines anywhere. */
export const squeeze = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '')
/** Text only: a control character would be a key press, and a first `!` a command for the shell. */
export const typeable = (s: string) =>
  s
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/^!/, ' !')

/** A tmux window with a coding agent's own program in it: what it shows, and typing into it the way a person would. */
export abstract class TuiWindow<S extends TuiScreen> {
  protected readonly tui: TuiOptions
  /** what the page calls the program */
  private readonly program: string
  private readonly tag: string
  /** what stands in the box for a text that is too long to show */
  private readonly pasted: RegExp
  private queue: Promise<unknown> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | null = null
  protected over = false
  private missed = 0

  constructor(tui: TuiOptions, { program, tag, pasted }: { program: string; tag: string; pasted: RegExp }) {
    this.tui = tui
    this.program = program
    this.tag = tag
    this.pasted = pasted
  }

  protected abstract see(ansi: string): S
  /** what it wrote down since the last look */
  protected abstract read(): void
  protected abstract shown(s: S): void
  protected abstract ended(): void

  get name(): string {
    return this.tui.name
  }

  close(): void {
    this.over = true
    if (this.timer) clearTimeout(this.timer)
  }

  protected gone(): BusyError {
    return new BusyError(`${this.program} isn’t open in ${this.name} any more.`)
  }

  /** One thing after the other: nothing is typed while something else is, or read in between. */
  protected do<T>(what: () => Promise<T>): Promise<T> {
    const mine = this.queue.then(() => {
      if (this.over) throw this.gone()
      return what()
    })
    this.queue = mine.catch(() => undefined)
    return mine
  }

  /** Looks at it now, and from now on. */
  protected look(): void {
    this.do(() => this.poll())
      .catch((err: unknown) => this.over || console.warn(`[${this.tag}] ${this.name}: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        if (this.over) return
        this.timer = setTimeout(() => this.look(), this.tui.everyMs ?? 400)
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
      return this.shown(screen)
    }
    // a tmux that is busy doesn't answer once
    if (++this.missed < 3) return
    this.close()
    this.ended()
  }

  /** What it shows; null when the program isn't in it. */
  protected async screen(): Promise<S | null> {
    const { tmux, pane } = this.tui
    const program = await tmux(['display-message', '-p', '-t', pane, '#{pane_current_command}']).catch(() => '')
    if (!program || SHELL.test(program)) return null
    return this.see(await tmux(['capture-pane', '-p', '-e', '-t', pane]).catch(() => ''))
  }

  protected async key(...keys: string[]): Promise<void> {
    const { tmux, pane } = this.tui
    // somebody scrolled back in it: keys would move around in there
    if ((await tmux(['display-message', '-p', '-t', pane, '#{pane_in_mode}']).catch(() => '')) === '1') await tmux(['send-keys', '-t', pane, '-X', 'cancel'])
    await tmux(['send-keys', '-t', pane, ...keys])
  }

  protected async put(text: string): Promise<void> {
    const { tmux, pane } = this.tui
    const buffer = `sparkman-${this.tag}-${pane.slice(1)}`
    await tmux(['load-buffer', '-b', buffer, '-'], text)
    await tmux(['paste-buffer', '-p', '-d', '-b', buffer, '-t', pane])
  }

  /** Looks until `ok` says yes; null when it doesn't in time. */
  protected async until<T extends S>(ok: (s: S) => s is T, ms?: number): Promise<T | null>
  protected async until(ok: (s: S) => boolean, ms?: number): Promise<S | null>
  protected async until(ok: (s: S) => boolean, ms = 3000): Promise<S | null> {
    for (const end = Date.now() + ms; ; await nap(this.tui.tickMs ?? 60)) {
      const s = await this.screen()
      if (!s) throw this.gone()
      if (ok(s)) return s
      if (Date.now() >= end) return null
    }
  }

  /** Its message box, with nothing in it. */
  protected async box(): Promise<void> {
    const s = await this.until((x) => x.kind === 'box', 1500)
    if (s?.kind !== 'box') throw new BusyError(`${this.name} shows something that has to be answered or closed first.`)
    if (s.draft) throw new BusyError(`There is a half-written message in ${this.name}. Send or clear it there first.`)
  }

  /** Writes a message into the box and sends it. */
  send(message: string): Promise<void> {
    return this.do(() => this.type(message))
  }

  protected async type(message: string): Promise<void> {
    await this.box()
    await this.enter(message)
  }

  /** Puts a message into the box, behind what is there, and sends it. */
  protected async enter(message: string): Promise<void> {
    const text = typeable(message).trim()
    // the space closes the list that opens behind a command or a file name, so that Enter sends
    await this.put(`${text} `)
    const end = squeeze(text).slice(-24)
    const there = await this.until((s) => s.kind === 'box' && !!s.draft && (this.pasted.test(s.draft) || squeeze(s.draft).endsWith(end)))
    if (!there) throw new BusyError(`The message didn’t get into ${this.name}. Look there before you send it again.`)
    await this.key('Enter')
    if (await this.until((s) => s.kind !== 'box' || !s.draft)) return
    throw new BusyError(`The message is in ${this.name}, but it wasn’t sent. Press Enter there.`)
  }

  /** Line by line, as far as it goes. */
  protected async clear(): Promise<boolean> {
    for (let i = 0; i < 6; i++) {
      const s = await this.until((x) => x.kind === 'box', 500)
      if (s?.kind !== 'box') return false
      if (!s.draft) return true
      await this.key('-N', '20', 'C-u')
      if (await this.until((x) => x.kind === 'box' && !x.draft, 400)) return true
    }
    return false
  }
}
