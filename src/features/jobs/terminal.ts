/**
 * A job's output as a terminal would leave it, in plain text: escape sequences (colours, cursor moves) are dropped,
 * `\r` returns to the start of the line so progress bars overwrite themselves, `\b` steps back, and erase-line
 * (`ESC[K`) clears. Chunks may split anything, escape sequences included. Old lines are dropped once the text
 * passes `maxChars`, so a long job never holds more than that.
 */

const ESC = '\x1b'
/** CSI (ESC [ … final), OSC (ESC ] … BEL or ESC \), a charset choice (ESC ( B), or a two-byte escape */
// eslint-disable-next-line no-control-regex
const SEQUENCE = /\x1b(?:\[([0-?]*)[ -/]*([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]+[0-~]|[@-Z\\-_])/y
/** an escape sequence that the chunk ended in the middle of */
// eslint-disable-next-line no-control-regex
const UNFINISHED = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[ -/]+)?$/
/** text up to the next control character (tabs are text) */
// eslint-disable-next-line no-control-regex
const PLAIN = /[^\x00-\x08\x0a-\x1f\x7f]+/y

export const DEFAULT_MAX_CHARS = 2_000_000

export class Terminal {
  /** finished lines; `lines[0]` is line number `dropped` of the whole output */
  readonly lines: string[] = []
  /** the line being written */
  current = ''
  /** lines dropped from the front to stay under maxChars */
  dropped = 0
  /** how often it was emptied: line numbers start over with each */
  resets = 0
  private col = 0
  private pending = ''
  private chars = 0
  private maxChars: number

  constructor(maxChars = DEFAULT_MAX_CHARS) {
    this.maxChars = maxChars
  }

  reset(): void {
    this.resets++
    this.lines.length = 0
    this.current = ''
    this.dropped = 0
    this.col = 0
    this.pending = ''
    this.chars = 0
  }

  /** total lines including the current one, counting dropped ones */
  get lineCount(): number {
    return this.dropped + this.lines.length + 1
  }

  write(chunk: string): void {
    let s = this.pending + chunk
    this.pending = ''
    const cut = UNFINISHED.exec(s)
    // (an "escape" that never ends is dropped rather than held forever)
    if (cut && cut[0].length > 0 && cut[0].length < 4096) {
      this.pending = cut[0]
      s = s.slice(0, cut.index)
    }
    let i = 0
    while (i < s.length) {
      const ch = s[i]
      if (ch === '\n') {
        this.newline()
        i++
      } else if (ch === '\r') {
        this.col = 0
        i++
      } else if (ch === '\b') {
        this.col = Math.max(0, this.col - 1)
        i++
      } else if (ch === ESC) {
        SEQUENCE.lastIndex = i
        const m = SEQUENCE.exec(s)
        if (!m) {
          i++
          continue
        }
        // erase in line: 0/empty from the cursor, 1 to the cursor, 2 the whole line
        if (m[2] === 'K') {
          const n = m[1] || '0'
          if (n === '0') this.current = this.current.slice(0, this.col)
          else if (n === '1') this.current = ' '.repeat(this.col) + this.current.slice(this.col)
          else if (n === '2') this.current = ''
        }
        i = SEQUENCE.lastIndex
      } else {
        PLAIN.lastIndex = i
        const m = PLAIN.exec(s)
        if (m) {
          this.put(m[0])
          i = PLAIN.lastIndex
        } else {
          i++ // other control characters
        }
      }
    }
  }

  /** the whole retained text */
  text(): string {
    return this.lines.length ? `${this.lines.join('\n')}\n${this.current}` : this.current
  }

  private put(text: string): void {
    const line = this.current
    // the common case: writing at the end of the line
    if (this.col >= line.length) this.current = line + ' '.repeat(this.col - line.length) + text
    else this.current = line.slice(0, this.col) + text + line.slice(this.col + text.length)
    this.col += text.length
    // a line that never ends (a dump without newlines) is wrapped rather than grown without bound
    if (this.current.length > this.maxChars / 8) this.newline()
  }

  private newline(): void {
    this.lines.push(this.current)
    this.chars += this.current.length + 1
    this.current = ''
    this.col = 0
    if (this.chars > this.maxChars) this.trim()
  }

  private trim(): void {
    // drop down to 90 % so trimming happens now and then, not on every line
    const target = this.maxChars * 0.9
    let n = 0
    while (n < this.lines.length && this.chars > target) this.chars -= this.lines[n++].length + 1
    this.lines.splice(0, n)
    this.dropped += n
  }
}
