import { expect, it } from 'vitest'
import { boxes, css, evened, fitted, GAP, idsIn, instead, isUsual, LAYOUTS, LEAST, least, more, moved, MOST, pixels, place, read, sideAt, splits, usual, without, write, type Tree } from './layout'

const ids = (many: number) => 'abcdef'.slice(0, many).split('')
/** `a|(b/c)`: a row of a, and of a column with b and c */
const show = (t: Tree | null): string => (t === null ? '' : 'kids' in t ? t.kids.map((k) => ('kids' in k ? `(${show(k)})` : show(k))).join(t.dir === 'row' ? '|' : '/') : t.id)
const FULL = { w: 1600, h: 1000 }

it('as usual, a third one goes below the right one and a fourth below the left one', () => {
  expect([0, 1, 2, 3, 4, 5, 6].map((n) => show(usual(ids(n))))).toEqual(['', 'a', 'a|b', 'a|(b/c)', '(a/d)|(b/c)', '(a|b|c)/(d|e)', '(a|b|c)/(d|e|f)'])
})

it('puts one at a side of another, moves one that is there, and swaps two', () => {
  const t = usual(ids(3))
  expect(show(place(t, 'x', 'a', 'left'))).toBe('x|a|(b/c)')
  expect(show(place(t, 'x', 'b', 'top'))).toBe('a|(x/b/c)')
  expect(show(place(t, 'x', 'b', 'right'))).toBe('a|((b|x)/c)')
  expect(show(place(t, 'x', 'b', 'center'))).toBe('a|(x/c)')
  expect(show(place(t, 'a', 'c', 'bottom'))).toBe('b/c/a')
  expect(show(place(t, 'a', 'c', 'center'))).toBe('c|(b/a)')
  expect(place(t, 'a', 'a', 'left')).toBe(t)
  expect(show(place(null, 'x', '', 'center'))).toBe('x')
  // the others keep their sizes: the new one takes half of the one it came to
  const three = place(usual(['a', 'b']), 'x', 'a', 'left')
  expect('kids' in three && three.sizes).toEqual([0.25, 0.25, 0.5])
})

it('when one closes, what was next to it takes its room', () => {
  const t = usual(ids(4))
  expect(show(without(t, 'a'))).toBe('d|(b/c)')
  expect(show(without(t, 'b'))).toBe('(a/d)|c')
  expect(without(usual(['a']), 'a')).toBeNull()
  expect(show(instead(t!, 'b', 'x'))).toBe('(a/d)|(x/c)')
  // it turned into one that is open already
  expect(show(instead(t!, 'b', 'c'))).toBe('(a/d)|c')
})

it('goes into the address and comes back', () => {
  const trees = [...LAYOUTS.map((l) => l.of(ids(l.many))), place(LAYOUTS[3].of(ids(3)), 'x', 'b', 'right')]
  for (const t of trees) expect(write(read(write(t), idsIn(t))!)).toBe(write(t))
  expect(write(LAYOUTS[3].of(ids(3)))).toBe('r2.600.0.400.c2.500.1.500.2')
  // anything else isn't one
  for (const s of ['', '0', 'r2.500.0.500', 'r2.500.0.500.0', 'r2.500.1.500.0', 'r2.0.0.500.1', 'r2.-5.0.5.1', 'r2.5.0.5.1.5', 'r3.5.0.5.1.5.2', 'x2.5.0.5.1', 'r2.a.0.5.1']) expect(read(s, ['a', 'b'])).toBeNull()
  expect(LAYOUTS.filter((l) => isUsual(l.of(ids(l.many)))).map((l) => l.name)).toEqual(['One', 'Two', 'Six'])
})

it('says where each one goes', () => {
  const { panes, lines } = boxes(usual(ids(3))!)
  const at = (id: string) => Object.values(panes.get(id)!).map((l, i) => pixels(l, i % 2 ? 1000 : 1616))
  expect([at('a'), at('b'), at('c')]).toEqual([[0, 0, 800, 1000], [816, 0, 800, 492], [816, 508, 800, 492]])
  expect(lines.map((l) => [l.dir, l.path, l.after])).toEqual([['col', [1], 0], ['row', [], 0]].reverse())
  expect(css([0.5, -8])).toBe('calc(50% + -8px)')
})

it('a line moves no further than the ones beside it can take', () => {
  const t = LAYOUTS[2].of(ids(3))
  const [first] = boxes(t).lines
  const wide = (x: Tree) => Object.values(boxes(x).panes.get('a')!).map((l) => Math.round(pixels(l, FULL.w)))[2]
  expect(wide(moved(t, first, 100, FULL)) - wide(t)).toBe(100)
  expect(wide(moved(t, first, -5000, FULL))).toBe(LEAST.w)
  const far = moved(t, first, 5000, FULL)
  expect('kids' in far && far.sizes[2]).toBeCloseTo(1 / 3)
  expect(write(evened(far, []))).toBe(write(t))
  // a part with two in it needs room for both
  const two = place(usual(['a', 'b'])!, 'c', 'b', 'right')
  const nested = place(two, 'd', 'b', 'bottom')
  expect(least(nested)).toEqual({ w: 3 * LEAST.w + 2 * GAP, h: 2 * LEAST.h + GAP })
})

it('shows what has room, those used last first', () => {
  const t = usual(ids(4))
  const on = (w: number, h: number) => show(fitted(t, ['c', 'b', 'a', 'd'], { w, h }))
  expect([on(1000, 700), on(1000, 300), on(400, 700), on(200, 100)]).toEqual(['(a/d)|(b/c)', 'a|c', 'b/c', 'c'])
  // sizes from a larger screen still leave each one its least
  const slim = read('r3.100.0.100.1.800.2', ids(3))
  const { panes } = boxes(fitted(slim, ids(3), { w: 1000, h: 500 })!)
  expect(Math.round(pixels(panes.get('a')!.w, 1000))).toBeGreaterThanOrEqual(LEAST.w)
})

it('one more goes where there is room', () => {
  let t = usual(['a'])
  for (const id of ids(6).slice(1)) t = more(t, id, idsIn(t).at(-1), FULL)
  expect(idsIn(t)).toHaveLength(MOST)
  expect(more(t, 'x', 'a', FULL)).toBeNull()
  expect(show(more(usual(ids(3)), 'd', 'a', FULL))).toBe('(a/d)|(b/c)')
  // somebody chose columns: it goes to the one they are in
  expect(show(more(LAYOUTS[2].of(ids(3)), 'x', 'b', FULL))).toBe('a|(b/x)|c')
  // too low for two rows, too narrow for three columns
  expect(more(usual(ids(2)), 'x', 'a', { w: 800, h: 380 })).toBeNull()
  expect(more(null, 'x', undefined, FULL)).toEqual({ id: 'x' })
})

it('the edges of a conversation split it, its middle takes its place', () => {
  expect([sideAt(0.1, 0.5), sideAt(0.9, 0.4), sideAt(0.5, 0.05), sideAt(0.4, 0.9), sideAt(0.5, 0.5), sideAt(0.1, 0.02)]).toEqual(['left', 'right', 'top', 'bottom', 'center', 'top'])
  expect([splits({ w: 500, h: 700 }, 'left'), splits({ w: 500, h: 700 }, 'top'), splits({ w: 10, h: 10 }, 'center')]).toEqual([false, true, true])
})
