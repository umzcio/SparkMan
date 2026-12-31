/** What something on the page is, without what makes it look like this page: Word, Outlook and Excel have their own look. */

interface Block {
  /** what stands in a line of its own: `text` and `head` without their paragraph */
  kind: 'text' | 'line' | 'head' | 'other'
  html: string
}

/** Outlook has no room around paragraphs and throws away what they bring along, so the room is an empty one, as if typed. */
const NO_ROOM = 'margin:0'
const EMPTY = `<p style="${NO_ROOM}"><br></p>`
const MONO = 'font-family:Consolas,Menlo,monospace'

const KEPT = new Set(['STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'SUB', 'SUP'])
const IN_A_LINE = new Set([...KEPT, 'A', 'CODE', 'SPAN', 'BDI', 'LABEL', 'SMALL', 'TIME', 'BR', 'KBD', 'IMG', 'INPUT'])
const LEFT_OUT = 'button, svg, img, video, input, textarea, select, style, script, [aria-hidden=true], .sr-only'

const escaped = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The part of a page that is `within` a selection, or all of it. */
class Reader {
  private within?: Range

  constructor(within?: Range) {
    this.within = within
  }

  taken = (n: Node) => {
    if (this.within && !this.within.intersectsNode(n)) return false
    if (!(n instanceof Element)) return true
    if (n.matches(LEFT_OUT)) return false
    const { display, userSelect } = getComputedStyle(n)
    return display !== 'none' && userSelect !== 'none'
  }

  /** What is written there, letter by letter. */
  written(n: Node): string {
    if (!this.taken(n)) return ''
    if (!(n instanceof Text)) return n.nodeName === 'BR' ? '\n' : [...n.childNodes].map((c) => this.written(c)).join('')
    const { startContainer, startOffset, endContainer, endOffset } = this.within ?? {}
    return n.data.slice(n === startContainer ? startOffset : 0, n === endContainer ? endOffset : undefined)
  }

  line(n: Node): string {
    if (n instanceof Text) {
      const text = escaped(this.written(n))
      const asWritten = n.parentElement && /^(pre|break)/.test(getComputedStyle(n.parentElement).whiteSpace)
      return asWritten ? text.replace(/ {2}/g, ' &nbsp;').replace(/\n/g, '<br>') : text.replace(/\s+/g, ' ')
    }
    if (!(n instanceof HTMLElement) || !this.taken(n)) return ''
    if (n.tagName === 'BR') return '<br>'
    const inner = [...n.childNodes].map((c) => this.line(c)).join('')
    if (!inner) return ''
    if (n.tagName === 'CODE') return `<code style="${MONO}">${inner}</code>`
    // a link into this page leads nowhere from a letter
    if (n instanceof HTMLAnchorElement && n.dataset.file === undefined && /^(https?|mailto):/.test(n.href)) return `<a href="${escaped(n.href)}">${inner}</a>`
    const tag = n.tagName.toLowerCase()
    return KEPT.has(n.tagName) ? `<${tag}>${inner}</${tag}>` : inner
  }

  /** What stands one below the other in an element. */
  inside(parent: Element, kind: 'text' | 'line' | 'head'): Block[] {
    const all: Block[] = []
    let line = ''
    const ended = () => {
      const html = line.replace(/^(\s|<br>)+|(\s|<br>)+$/g, '')
      if (html) all.push({ kind, html })
      line = ''
    }
    for (const n of parent.childNodes) {
      if (!(n instanceof Element) || IN_A_LINE.has(n.tagName)) {
        line += this.line(n)
        continue
      }
      ended()
      if (this.taken(n)) all.push(...this.blocks(n))
    }
    ended()
    return all
  }

  blocks(e: Element): Block[] {
    const other = (html: string): Block[] => (html ? [{ kind: 'other', html }] : [])
    if (e instanceof HTMLOListElement || e instanceof HTMLUListElement) return other(this.list(e))
    if (e instanceof HTMLTableElement) return other(this.table(e))
    switch (e.tagName) {
      case 'P':
        return this.inside(e, 'text')
      case 'PRE': {
        const text = this.written(e).replace(/\n$/, '')
        return other(text && `<pre style="${NO_ROOM};${MONO};white-space:pre-wrap">${escaped(text)}</pre>`)
      }
      case 'BLOCKQUOTE': {
        const quoted = joined(this.inside(e, 'text'))
        return other(quoted && `<blockquote style="margin:0 0 0 16px">${quoted}</blockquote>`)
      }
      case 'HR':
        return other('<hr>')
    }
    return this.inside(e, /^H[1-6]$/.test(e.tagName) ? 'head' : 'line')
  }

  /** In a list or a table, where a paragraph would only add room. */
  cell(e: Element): string {
    const said = (b?: Block) => b && b.kind !== 'other'
    return this.inside(e, 'text')
      .map((b, i, all) => (said(b) && said(all[i - 1]) ? '<br><br>' : '') + (b.kind === 'head' ? `<strong>${b.html}</strong>` : b.html))
      .join('')
  }

  list(e: HTMLOListElement | HTMLUListElement): string {
    const items = [...e.children].map((li) => (this.taken(li) ? this.cell(li) : ''))
    const first = items.findIndex(Boolean)
    if (first < 0) return ''
    const tag = e.tagName.toLowerCase()
    const from = e instanceof HTMLOListElement ? e.start + first : 1
    return `<${tag}${from === 1 ? '' : ` start="${from}"`} style="margin-top:0;margin-bottom:0">${items.filter(Boolean).map((li) => `<li>${li}</li>`).join('')}</${tag}>`
  }

  table(e: HTMLTableElement): string {
    const rows = [...e.rows].filter(this.taken).map((row) => {
      const cells = [...row.cells].filter(this.taken).map((c) => {
        const tag = c.tagName.toLowerCase()
        const spans = (c.colSpan > 1 ? ` colspan="${c.colSpan}"` : '') + (c.rowSpan > 1 ? ` rowspan="${c.rowSpan}"` : '')
        return `<${tag}${spans}>${this.cell(c)}</${tag}>`
      })
      return `<tr>${cells.join('')}</tr>`
    })
    return rows.length ? `<table border="1" cellpadding="4" style="border-collapse:collapse"><tbody>${rows.join('')}</tbody></table>` : ''
  }
}

function joined(blocks: Block[]): string {
  return blocks
    .map(({ kind, html }, i) => {
      const above = blocks[i - 1]?.kind
      const room = above && above !== 'head' && !(above === 'line' && kind === 'line')
      return (room ? EMPTY : '') + (kind === 'other' ? html : `<p style="${NO_ROOM}">${kind === 'head' ? `<strong>${html}</strong>` : html}</p>`)
    })
    .join('')
}

export const plainHtml = (shown: Element): string => joined(new Reader().blocks(shown))

/** The same for what is selected; nothing for a part of a box, which is only text. */
export function selectedHtml(range: Range): string | undefined {
  let at = range.commonAncestorContainer
  while (!(at instanceof Element) || IN_A_LINE.has(at.tagName)) at = at.parentNode!
  if (at.closest('pre')) return undefined
  const reader = new Reader(range)
  // some rows are a table, too, but a part of one cell or of one point in a list is just text
  const table = /^(TR|TBODY|THEAD)$/.test(at.tagName) ? at.closest('table') : null
  const blocks = table ? reader.blocks(table) : /^(P|LI|TD|TH|H[1-6])$/.test(at.tagName) ? reader.inside(at, 'text') : reader.blocks(at)
  // in the middle of a sentence, it has to go on there
  return blocks.length === 1 && blocks[0].kind !== 'other' ? blocks[0].html : joined(blocks) || undefined
}
