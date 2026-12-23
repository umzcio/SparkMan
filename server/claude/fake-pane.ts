export interface FakeQuestion {
  lines: string[]
  options: string[]
  /** what stands below an option */
  hints?: string[]
  /** several can be picked; Tab goes to the line that sends them */
  multi?: boolean
  /** the picked options, or the words written into the last one; null when it was closed with Escape */
  done: (answer: string[] | null) => void
}

const RULE = '─'.repeat(60)
const FAINT = '\u001b[2m'
const PLAIN = '\u001b[0m'

/** A Claude Code window that only exists here: draws what the real one draws, and takes keys and pasted text like it. */
export class FakePane {
  box = ''
  stash: string | null = null
  question: FakeQuestion | null = null
  private at = 0
  private picked = new Set<number>()
  private words: string | null = null
  private pasted = 0
  private images = 0
  /** lines that fit */
  height = 40
  private readonly on: { send: (text: string) => void; stop: () => void }

  constructor(on: { send: (text: string) => void; stop: () => void }) {
    this.on = on
  }

  ask(q: FakeQuestion): void {
    this.question = q
    this.at = 0
    this.picked = new Set()
    this.words = null
  }

  screen(): string {
    return this.drawn().split('\n').slice(-this.height).join('\n')
  }

  private drawn(): string {
    const q = this.question
    if (!q) {
      const [first, ...rest] = this.box.split('\n')
      const box = this.box ? [`❯ ${first}`, ...rest.map((l) => `  ${l}`)] : [`❯ ${FAINT}Try "fix the typecheck"${PLAIN}`]
      return ['● Something said before', this.stash === null ? '' : `${' '.repeat(40)}\u001b[38;5;248m◐ medium · draft stashed${PLAIN}`, `\u001b[38;5;244m${RULE}`, `\u001b[39m${box.join('\n')}`, `\u001b[38;5;2m${RULE}${PLAIN}`, '  ⏸ manual mode on', ''].join('\n')
    }
    const last = q.options.length - 1
    const options = q.options.flatMap((o, i) => [`  ${i === this.at ? '❯' : ' '} ${i + 1}. ${q.multi ? `[${this.picked.has(i) ? '✔' : ' '}] ` : ''}${i === last && this.words ? this.words : o}`, ...(q.hints?.[i] ? [`       ${q.hints[i]}`] : [])])
    if (q.multi) options.push(`  ${this.at === q.options.length ? '❯' : ' '}    Submit`)
    return ['● Something said before', '', RULE, ...q.lines.map((l) => `  ${l}`), '', ...options, '', '  enter to select · esc to cancel', ''].join('\n')
  }

  paste(text: string): void {
    if (this.question) {
      if (this.words !== null) this.words += text
      return
    }
    if (/^\/\S+\.(?:png|jpg|gif|webp)$/.test(text)) this.box += `[Image #${++this.images}]`
    else if (text.length > 800 || text.split('\n').length > 4) this.box += `[Pasted text #${++this.pasted}]`
    else this.box += text
  }

  key(key: string): void {
    const q = this.question
    if (!q) {
      if (key === 'Enter' && this.box.trim()) {
        const text = this.box.trim()
        this.box = this.stash ?? ''
        this.stash = null
        this.images = 0
        this.on.send(text)
      } else if (key === 'C-s') [this.box, this.stash] = this.box ? ['', this.box] : [this.stash ?? '', null]
      else if (key === 'Escape') this.on.stop()
      return
    }
    const n = q.options.length
    const answer = (a: string[] | null) => {
      this.question = null
      q.done(a)
    }
    const pick = (i: number) => {
      this.at = i
      if (/^Type something/.test(q.options[i])) this.words = ''
      else if (q.multi) {
        if (!this.picked.delete(i)) this.picked.add(i)
      } else answer([q.options[i]])
    }
    if (key === 'Escape') answer(null)
    else if (key === 'Up' || key === 'Down') this.at = (this.at + (key === 'Up' ? n - 1 : 1)) % n
    else if (key === 'Tab' && q.multi) this.at = n
    else if (key === 'Enter' && this.at === n) answer([...this.picked].sort().map((i) => q.options[i]))
    else if (key === 'Enter' && this.words !== null) answer([this.words])
    else if (key === 'Enter' || key === 'Space') pick(this.at)
    else if (/^\d$/.test(key) && Number(key) >= 1 && Number(key) <= n) pick(Number(key) - 1)
  }
}
