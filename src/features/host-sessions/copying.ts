/** What goes to the clipboard: the text as it was written and, for programs that show more than text, how it looks. */
export interface Copied {
  text: string
  html?: string
}

export async function toClipboard({ text, html }: Copied): Promise<void> {
  if (html === undefined || typeof ClipboardItem === 'undefined') return navigator.clipboard.writeText(text)
  const as = (type: string, what: string) => ({ [type]: new Blob([what], { type }) })
  const both = new ClipboardItem({ ...as('text/plain', text), ...as('text/html', html) })
  // the text alone is better than nothing
  await navigator.clipboard.write([both]).catch(() => navigator.clipboard.writeText(text))
}

const KEPT = new Set(['href', 'colspan', 'rowspan'])

/** What is on the page without what makes it look like this page: Word, Mail and Excel have their own look. */
export function plainHtml(shown: HTMLElement): string {
  const copy = shown.cloneNode(true) as HTMLElement
  copy.querySelectorAll('button, svg').forEach((e) => e.remove())
  // a link into this page leads nowhere from a letter
  copy.querySelectorAll('a[data-file]').forEach((e) => e.replaceWith(...e.childNodes))
  for (const e of [copy, ...copy.querySelectorAll('*')]) {
    for (const name of e.getAttributeNames()) if (!KEPT.has(name)) e.removeAttribute(name)
    if (e.tagName !== 'TABLE') continue
    e.setAttribute('border', '1')
    e.setAttribute('cellpadding', '4')
    e.setAttribute('style', 'border-collapse: collapse')
  }
  return copy.outerHTML
}

const PROSE = new Set(['text', 'txt', 'plain', 'plaintext', 'markdown', 'md'])

/**
 * Whether the long lines of a box go on below instead of running out of it. Code keeps its lines, and so does what is only
 * readable in columns: tables, trees, the output of a command.
 */
export function folds(language: string | undefined, text: string): boolean {
  if (language !== undefined && !PROSE.has(language)) return false
  const inColumns = text.split('\n').filter((line) => /^\s*\||[^\s.:!?](?:\t| {2,})\S/.test(line))
  return inColumns.length < 2 && !/[\u2500-\u259f]/.test(text)
}
