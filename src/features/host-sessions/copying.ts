import type { ClipboardEvent } from 'react'
import { selectedHtml } from './plain-html'
import { selectedIn, textOf } from './selected'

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

/** Copies what is selected in an element, instead of the browser: that one takes along the colors of this page. */
export function copyPlain(e: ClipboardEvent<HTMLElement>, inside: HTMLElement | null) {
  if ((e.target as Element).closest('input, textarea')) return
  const range = inside && selectedIn(inside)
  if (!range) return
  e.preventDefault()
  e.clipboardData.setData('text/plain', textOf(document.getSelection()!, range, inside))
  const html = selectedHtml(range)
  if (html) e.clipboardData.setData('text/html', html)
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
