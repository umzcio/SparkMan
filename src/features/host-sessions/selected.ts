import { withMarks } from '@/host-sessions/quotes'

/** Such a click opens a menu; on a Mac, Control makes it one. */
export const forMenu = (e: Pick<MouseEvent, 'button' | 'ctrlKey'>) => e.button === 2 || (e.button === 0 && e.ctrlKey)

/** What is selected in an element; null when that is nothing, or goes beyond it. */
export function selectedIn(inside: HTMLElement): Range | null {
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !selection.toString().trim()) return null
  const range = selection.getRangeAt(0)
  // three clicks on the last paragraph select up to the start of what follows
  return inside.contains(range.startContainer) && (inside.contains(range.endContainer) || range.endOffset === 0) ? range.cloneRange() : null
}

/** Whether a place on the screen is in what is selected. As browsers see it, that is where the cursor would go: beside a line counts, too. */
export function isOn(range: Range, x: number, y: number): boolean {
  const at = document.caretPositionFromPoint?.(x, y)
  const place = at ? { node: at.offsetNode, offset: at.offset } : null
  // Safari before 18.4
  const old = place ? null : document.caretRangeFromPoint?.(x, y)
  const [node, offset] = place ? [place.node, place.offset] : [old?.startContainer, old?.startOffset]
  return node !== undefined && range.isPointInRange(node, offset ?? 0)
}

/** What is selected, with the numbers of lists and the borders of tables, which browsers leave out. */
export function textOf(selection: Selection, range: Range, inside: HTMLElement): string {
  const within = (e: Element) => range.intersectsNode(e)
  const text = selection.toString()
  const entries = [...inside.querySelectorAll('li')].filter(within).map((li) => {
    const list = li.parentElement
    const number = list instanceof HTMLOListElement ? list.start + [...list.children].indexOf(li) : null
    let deep = ''
    for (let up = list?.closest('li'); up; up = up.parentElement?.closest('li')) deep += '  '
    return { mark: `${deep}${number === null ? '-' : `${number}.`} `, line: li.innerText.trimStart().split('\n')[0] }
  })
  return withMarks([...inside.querySelectorAll('table')].some(within) ? text.replace(/\t/g, ' | ') : text, entries)
}

/** Where the selection ends that somebody just made, on the screen. */
export function endOf(selection: Selection, range: Range, pointer: { x: number; y: number } | null): { x: number; top: number; bottom: number; up: boolean } {
  const up = range.startContainer === selection.focusNode && range.startOffset === selection.focusOffset
  const caret = document.createRange()
  caret.setStart(selection.focusNode!, selection.focusOffset)
  const at = caret.getClientRects()[0]
  if (at?.height && (!pointer || Math.abs(at.top + at.height / 2 - pointer.y) < 40)) return { x: at.left, top: at.top, bottom: at.bottom, up }
  // three clicks select up to the start of the next paragraph, which isn't where anybody looks: what counts is the last line
  const lines = [...range.getClientRects()].filter((r) => r.width > 1)
  const line = (up ? lines[0] : lines.at(-1)) ?? range.getBoundingClientRect()
  return { x: Math.max(line.left, Math.min(pointer?.x ?? (up ? line.left : line.right), line.right)), top: line.top, bottom: line.bottom, up }
}
