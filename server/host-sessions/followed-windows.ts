import { AgentWindows, type AgentWindowsOptions } from './windows.ts'

export interface FollowedOptions extends AgentWindowsOptions {
  /** what a warning in the log is about */
  tag: string
  /** the conversation on the screen of the program below this process */
  on: (pid: number) => string | null
}

/**
 * The tmux windows of an agent that is the only one with a conversation while it is open there: SparkMan reads what it
 * writes down, looks at its screen, and types there.
 */
export class FollowedWindows extends AgentWindows {
  private readonly tag: string
  private readonly on: (pid: number) => string | null
  /** where each was seen last */
  private readonly was = new Map<string, string>()
  /** a conversation is open in a window */
  follow: (conversation: string) => Promise<void> = async () => undefined
  /** the list of windows is up to date */
  looked: () => void = () => undefined
  /** the conversations that had one when SparkMan went away */
  before: () => string[] = () => []

  constructor(opts: FollowedOptions) {
    super({ up: (id, pid) => opts.on(pid) === id, opened: (id) => this.follow(id), ...opts })
    this.tag = opts.tag
    this.on = opts.on
  }

  override async look(force = false): Promise<void> {
    await super.look(force)
    for (const id of this.keys()) this.was.set(id, this.of(id)!.pane)
  }

  /** Whether the window it was in has another conversation on its screen by now: after a new one was begun there. */
  async others(conversation: string): Promise<boolean> {
    const pane = this.of(conversation)?.pane ?? this.was.get(conversation)
    const pid = pane ? Number(await this.tmux(['display-message', '-p', '-t', pane, '#{pane_pid}']).catch(() => '')) : 0
    const now = pid > 0 ? this.on(pid) : null
    return now !== null && now !== conversation
  }

  /** Its window is gone, and what was left to read is read. */
  protected gone(_conversation: string): void {}

  /** Follows the windows that are there, now and from now on. */
  watch(everyMs = 2000): () => void {
    let first = true
    const look = async () => {
      await this.look()
      // those whose window is gone, or has something else on its screen: they have a last look, too
      const gone = [...(first ? this.before() : []), ...[...this.was.keys()].filter((id) => !this.of(id))]
      first = false
      for (const id of new Set([...this.keys(), ...gone])) await this.follow(id).catch((err: unknown) => console.warn(`[${this.tag}] a window couldn’t be followed: ${err instanceof Error ? err.message : String(err)}`))
      for (const id of gone) {
        if (this.of(id)) continue
        this.was.delete(id)
        this.gone(id)
      }
      this.looked()
    }
    void look()
    const timer = setInterval(() => void look(), everyMs)
    timer.unref()
    return () => clearInterval(timer)
  }
}
