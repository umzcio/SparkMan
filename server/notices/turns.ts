import type { AgentEvent } from '../../src/host-sessions/protocol.ts'

/** What is worth telling about a turn that ended. */
export type TurnNews = { kind: 'answer' | 'failed'; text: string }

/** a session here also says when it only tries again */
const RETRIES = /: retrying \(attempt/

/**
 * Follows what one conversation says, and picks out the few turns somebody waits for. Sessions that work by themselves
 * end hundreds of turns a day: only the answer to a person counts, and the turn after which nothing that was started
 * along the way is still running.
 */
export class Turns {
  /** a person wrote, and hasn't got an answer yet */
  private asked = false
  /** they have got one, but something Claude started for it was still running */
  private owed = false
  /** it has told about an error, and nothing has worked since */
  private failing = false
  private said = ''
  private error = ''
  /** a turn that ended, until it is known what still runs */
  private ended: { said: string; answered: boolean } | null = null

  /** `wrote`: a person wrote something, so what was told before is behind them. */
  next(e: AgentEvent): TurnNews | 'wrote' | null {
    switch (e.kind) {
      case 'user':
        this.asked = true
        this.owed = false
        this.failing = false
        this.ended = null
        this.said = this.error = ''
        return 'wrote'
      case 'assistant_text':
        this.said = e.text
        this.error = ''
        return null
      case 'error':
        this.error = e.message
        return null
      case 'notice':
        if (e.source === 'api' && !RETRIES.test(e.text)) this.error = e.text
        // somebody stopped it: they know
        if (e.source === 'interrupted') {
          this.asked = false
          this.error = ''
        }
        return null
      case 'turn_end':
        if (e.stopped) {
          this.asked = false
          this.said = this.error = ''
          return null
        }
        return this.end(e.isError)
      default:
        return null
    }
  }

  private end(isError: boolean): TurnNews | null {
    const { said, error, asked } = this
    this.said = this.error = ''
    if (isError || error) {
      if (this.failing) return null
      this.failing = true
      return { kind: 'failed', text: error || said || 'It stopped with an error.' }
    }
    this.failing = false
    if (!said) return null
    this.ended = { said, answered: asked }
    if (!asked) return null
    this.asked = false
    return { kind: 'answer', text: said }
  }

  /** It isn't at work any more: an error that was the last thing it said is why. */
  stopped(): TurnNews | null {
    return this.error ? this.end(true) : null
  }

  /** Whether an ended turn waits for `settled`. */
  get open(): boolean {
    return this.ended !== null
  }

  /** What went on after the turn that ended last: something it had started (`running`), another turn, or nothing. */
  settled(now: 'running' | 'turn' | 'nothing'): TurnNews | null {
    const { ended } = this
    this.ended = null
    if (!ended) return null
    if (ended.answered) {
      this.owed = now === 'running'
      return null
    }
    if (!this.owed || now !== 'nothing') return null
    this.owed = false
    return { kind: 'answer', text: ended.said }
  }
}
