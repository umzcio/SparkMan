/** Somebody answers a part of what was said: it goes along as a quote, the way Markdown and mail write one. */

/** An entry of a list as it begins on the page, with the number or dash that stands before it there. */
export interface ListEntry {
  mark: string
  line: string
}

/** Browsers leave out what stands before the entries of a list; `entries` are in the order they come in the text. One that isn't selected from its start has none. */
export function withMarks(text: string, entries: ListEntry[]): string {
  const lines = text.split('\n')
  let at = 0
  for (const { mark, line } of entries) {
    // the last one can end in the middle
    const found = lines.findIndex((l, i) => i >= at && l !== '' && (l === line || (i === lines.length - 1 && line.startsWith(l))))
    if (found < 0) continue
    lines[found] = mark + lines[found]
    at = found + 1
  }
  return lines.join('\n')
}

const [MOST_LINES, MOST_CHARS] = [12, 1000]

/** Enough of a whole message to know which one is meant: a long one is in the conversation already. */
export function beginning(text: string): string {
  const all = text.trim().split('\n')
  let [lines, chars] = [0, 0]
  while (lines < all.length && lines < MOST_LINES && chars + all[lines].length <= MOST_CHARS) chars += all[lines++].length
  if (lines === all.length) return text.trim()
  const start = lines > 0 ? all.slice(0, lines).join('\n') : all[0].slice(0, MOST_CHARS).replace(/\s+\S*$/, '')
  return `${start.trimEnd()}\n…`
}

/** A selected text as a quote. */
export function asQuote(text: string): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    // Claude Code does the same with what is put into its box
    .replace(/\t/g, '    ')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '')
  return lines
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')
}

/** A message in pieces: what is quoted in it, and what is said to that. A message without a quote is one piece, as it is. */
export function quotesIn(text: string): Array<{ quoted: boolean; text: string }> {
  const out: Array<{ quoted: boolean; lines: string[] }> = []
  for (const line of text.split('\n')) {
    const quoted = /^>(?: |$)/.test(line)
    if (out.at(-1)?.quoted !== quoted) out.push({ quoted, lines: [] })
    out.at(-1)!.lines.push(quoted ? line.slice(2) : line)
  }
  if (!out.some((p) => p.quoted)) return [{ quoted: false, text }]
  // the empty lines around a quote only set it apart
  return out.map(({ quoted, lines }) => ({ quoted, text: lines.join('\n').replace(/^\n+|\s+$/g, '') })).filter((p) => p.text)
}
