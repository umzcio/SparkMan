/** How the open conversations share the screen: one of them, or several in a row or a column, each of which can be split again. */
export type Tree = Leaf | Split
export interface Leaf {
  id: string
}
export interface Split {
  dir: 'row' | 'col'
  kids: Tree[]
  /** the share of each; together 1 */
  sizes: number[]
}
export type Side = 'left' | 'right' | 'top' | 'bottom' | 'center'
export interface Size {
  w: number
  h: number
}

/** as many as go on one screen */
export const MOST = 6
/** between two conversations, in pixels */
export const GAP = 16
/** a conversation is no smaller than that */
export const LEAST: Size = { w: 280, h: 300 }

const isSplit = (t: Tree): t is Split => 'kids' in t
const leaf = (id: string): Leaf => ({ id })
const split = (dir: Split['dir'], kids: Tree[], sizes = kids.map(() => 1 / kids.length)): Split => ({ dir, kids, sizes })
const row = (...kids: Tree[]) => split('row', kids)
const col = (...kids: Tree[]) => split('col', kids)

/** From left to right and from top to bottom. */
export const idsIn = (t: Tree | null): string[] => (t === null ? [] : isSplit(t) ? t.kids.flatMap(idsIn) : [t.id])

/** Without what is gone, and without a row in a row. */
function tidy(t: Tree | null): Tree | null {
  if (t === null || !isSplit(t)) return t
  const parts = t.kids.flatMap((kid, i) => {
    const k = tidy(kid)
    if (k === null) return []
    return isSplit(k) && k.dir === t.dir ? k.kids.map((g, j) => ({ t: g, size: t.sizes[i] * k.sizes[j] })) : [{ t: k, size: t.sizes[i] }]
  })
  if (parts.length < 2) return parts.at(0)?.t ?? null
  const all = parts.reduce((n, p) => n + p.size, 0)
  return split(t.dir, parts.map((p) => p.t), parts.map((p) => p.size / all))
}

const GONE = { dir: 'row', kids: [], sizes: [] } satisfies Split
/** `to` for each conversation. */
const each = (t: Tree, to: (l: Leaf) => Tree): Tree => (isSplit(t) ? { ...t, kids: t.kids.map((k) => each(k, to)) } : to(t))

/** One less: what was next to it takes its room. */
export const without = (t: Tree | null, id: string): Tree | null => t && tidy(each(t, (l) => (l.id === id ? GONE : l)))

/** Only these. */
export const only = (t: Tree | null, ids: string[]): Tree | null => t && tidy(each(t, (l) => (ids.includes(l.id) ? l : GONE)))

/** `to` in the place of `from`; when that one is open already, one less. */
export const instead = (t: Tree, from: string, to: string): Tree | null => (from === to ? t : idsIn(t).includes(to) ? without(t, from) : each(t, (l) => (l.id === from ? leaf(to) : l)))

/** Puts a conversation at a side of another one, or in its place; one that is open moves there, or the two change places. */
export function place(t: Tree | null, id: string, at: string, side: Side): Tree {
  if (t === null) return leaf(id)
  if (id === at) return t
  const there = idsIn(t).includes(id)
  if (side === 'center') return each(t, (l) => (l.id === at ? leaf(id) : l.id === id ? leaf(at) : l))
  const rest = there ? without(t, id)! : t
  const kids = (l: Leaf) => (side === 'left' || side === 'top' ? [leaf(id), l] : [l, leaf(id)])
  return tidy(each(rest, (l) => (l.id === at ? split(side === 'left' || side === 'right' ? 'row' : 'col', kids(l)) : l)))!
}

/** Ready-made ones, by how many go into them. */
export const LAYOUTS: { name: string; many: number; of: (ids: string[]) => Tree }[] = [
  { name: 'One', many: 1, of: ([a]) => leaf(a) },
  { name: 'Two', many: 2, of: (ids) => row(...ids.map(leaf)) },
  { name: 'Three columns', many: 3, of: (ids) => row(...ids.map(leaf)) },
  { name: 'One large, two beside it', many: 3, of: ([a, b, c]) => split('row', [leaf(a), col(leaf(b), leaf(c))], [0.6, 0.4]) },
  { name: 'Two above, one below', many: 3, of: ([a, b, c]) => col(row(leaf(a), leaf(b)), leaf(c)) },
  { name: 'Four', many: 4, of: ([a, b, c, d]) => row(col(leaf(a), leaf(c)), col(leaf(b), leaf(d))) },
  { name: 'Six', many: 6, of: (ids) => col(row(...ids.slice(0, 3).map(leaf)), row(...ids.slice(3).map(leaf))) },
]

/** Where nobody chose: side by side, a third one below the right one, a fourth one below the left one. */
export function usual(ids: string[]): Tree | null {
  const [a, b, c, d] = ids.map(leaf)
  if (ids.length > 4) return tidy(col(row(...ids.slice(0, 3).map(leaf)), row(...ids.slice(3).map(leaf))))
  return ids.length === 0 ? null : ids.length === 1 ? a : ids.length === 2 ? row(a, b) : ids.length === 3 ? row(a, col(b, c)) : row(col(a, d), col(b, c))
}

// ---- in the address ----

/** `r2.600.0.400.c2.500.1.500.2`: a row of two, 600 of 1000 for number 0, 400 for a column of two, … */
export function write(t: Tree): string {
  let n = 0
  const of = (k: Tree): string => (isSplit(k) ? [`${k.dir[0]}${k.kids.length}`, ...k.kids.flatMap((kid, i) => [Math.max(1, Math.round(k.sizes[i] * 1000)), of(kid)])].join('.') : String(n++))
  return of(t)
}

/** null when it isn't one for exactly these conversations. */
export function read(s: string, ids: string[]): Tree | null {
  const words = s.split('.')
  let [at, n] = [0, 0]
  const next = (): Tree | null => {
    const word = words.at(at++) ?? ''
    const many = Number(/^[rc]([2-9])$/.exec(word)?.[1])
    if (!many) return word === String(n) && n < ids.length ? leaf(ids[n++]) : null
    const [kids, sizes]: [Tree[], number[]] = [[], []]
    for (let i = 0; i < many; i++) {
      const size = Number(words.at(at++))
      const kid = next()
      if (kid === null || !(size > 0)) return null
      sizes.push(size)
      kids.push(kid)
    }
    const all = sizes.reduce((a, b) => a + b, 0)
    return split(word[0] === 'r' ? 'row' : 'col', kids, sizes.map((x) => x / all))
  }
  const t = next()
  return t !== null && at === words.length && n === ids.length ? tidy(t) : null
}

const same = (a: Tree, b: Tree) => write(a) === write(b) && idsIn(a).join() === idsIn(b).join()
/** It is as nobody chose it. */
export const isUsual = (t: Tree | null): boolean => t === null || same(t, usual(idsIn(t))!)

// ---- on the screen ----

/** A length: a share of the whole, and pixels. */
export type Length = [share: number, px: number]
export interface Box {
  x: Length
  y: Length
  w: Length
  h: Length
}
export interface Line {
  /** the split it is in, as the way there from the top, and after which of its parts it comes */
  path: number[]
  after: number
  dir: Split['dir']
  box: Box
  /** what the parts share: the length of the split without its lines */
  room: Length
}

const plus = (a: Length, b: Length): Length => [a[0] + b[0], a[1] + b[1]]
const times = (a: Length, n: number): Length => [a[0] * n, a[1] * n]
export const css = ([share, px]: Length): string => `calc(${+(share * 100).toFixed(4)}% + ${+px.toFixed(3)}px)`
export const pixels = ([share, px]: Length, all: number): number => share * all + px

/** Where everything goes. */
export function boxes(t: Tree): { panes: Map<string, Box>; lines: Line[] } {
  const panes = new Map<string, Box>()
  const lines: Line[] = []
  const go = (k: Tree, box: Box, path: number[]) => {
    if (!isSplit(k)) return void panes.set(k.id, box)
    const wide = k.dir === 'row'
    const room = plus(wide ? box.w : box.h, [0, -GAP * (k.kids.length - 1)])
    let at = wide ? box.x : box.y
    k.kids.forEach((kid, i) => {
      const long = times(room, k.sizes[i])
      go(kid, wide ? { ...box, x: at, w: long } : { ...box, y: at, h: long }, [...path, i])
      at = plus(at, long)
      if (i === k.kids.length - 1) return
      lines.push({ path, after: i, dir: k.dir, room, box: wide ? { ...box, x: at, w: [0, GAP] } : { ...box, y: at, h: [0, GAP] } })
      at = plus(at, [0, GAP])
    })
  }
  go(t, { x: [0, 0], y: [0, 0], w: [1, 0], h: [1, 0] }, [])
  return { panes, lines }
}

/** The room it needs at least. */
export function least(t: Tree): Size {
  if (!isSplit(t)) return LEAST
  const all = t.kids.map(least)
  const [sum, max] = [(k: keyof Size) => all.reduce((n, s) => n + s[k], GAP * (all.length - 1)), (k: keyof Size) => Math.max(...all.map((s) => s[k]))]
  return t.dir === 'row' ? { w: sum('w'), h: max('h') } : { w: max('w'), h: sum('h') }
}

export const goesInto = (t: Tree, { w, h }: Size): boolean => {
  const need = least(t)
  return need.w <= w && need.h <= h
}

/** The same with sizes that leave each one its least; only for one that has room. */
function eased(t: Tree, size: Size): Tree {
  if (!isSplit(t)) return t
  const long = t.dir === 'row' ? 'w' : 'h'
  const room = size[long] - GAP * (t.kids.length - 1)
  const needs = t.kids.map((k) => least(k)[long])
  let sizes = t.sizes.map((s) => s * room)
  if (sizes.some((s, i) => s < needs[i] - 0.5)) {
    const spare = room - needs.reduce((a, b) => a + b, 0)
    const over = sizes.map((s, i) => Math.max(0, s - needs[i]))
    const all = over.reduce((a, b) => a + b, 0)
    sizes = needs.map((n, i) => n + (all > 0 ? (over[i] / all) * spare : spare / needs.length))
  }
  return { ...t, sizes: sizes.map((s) => s / room), kids: t.kids.map((k, i) => eased(k, { ...size, [long]: sizes[i] })) }
}

/** What of it is on a screen of this size: as many as have room, those that come first in `order` before the others. */
export function fitted(t: Tree | null, order: string[], size: Size): Tree | null {
  let some = only(t, order.slice(0, 1))
  let ids = order.slice(0, 1)
  for (const id of order.slice(1)) {
    const next = only(t, [...ids, id])
    if (next && goesInto(next, size)) [some, ids] = [next, [...ids, id]]
  }
  return some && goesInto(some, size) ? eased(some, size) : some
}

/** Whether a conversation of this size can be split there. */
export const splits = (size: Size, side: Side): boolean => side === 'center' || (side === 'left' || side === 'right' ? size.w >= 2 * LEAST.w + GAP : size.h >= 2 * LEAST.h + GAP)

/** One more, wherever there is room: as usual while nobody chose, else next to or below `at`. null when there is none. */
export function more(t: Tree | null, id: string, at: string | undefined, size: Size): Tree | null {
  const ids = idsIn(t)
  if (t === null || ids.includes(id)) return t ?? leaf(id)
  if (ids.length >= MOST) return null
  const { panes } = boxes(t)
  const next = ids.length < 4 && isUsual(t) ? [usual([...ids, id])!] : []
  const order = [...ids].sort((a, b) => Number(b === at) - Number(a === at))
  const beside = order.flatMap((o) => {
    const { w, h } = panes.get(o)!
    const own = { w: pixels(w, size.w), h: pixels(h, size.h) }
    const sides: Side[] = own.w >= own.h ? ['right', 'bottom'] : ['bottom', 'right']
    return sides.filter((s) => splits(own, s)).map((s) => place(t, id, o, s))
  })
  return [...next, ...beside].find((n) => goesInto(n, size)) ?? null
}

/** The tree with other sizes in one of its splits. */
export function resized(t: Tree, path: number[], sizes: (now: Split) => number[]): Tree {
  if (!isSplit(t)) return t
  const [first, ...rest] = path
  return first === undefined ? { ...t, sizes: sizes(t) } : { ...t, kids: t.kids.map((k, i) => (i === first ? resized(k, rest, sizes) : k)) }
}

/** Moves a line by so many pixels; neither side gets smaller than it can be. `all`: the size of the whole. */
export function moved(t: Tree, line: Line, by: number, all: Size): Tree {
  const long = line.dir === 'row' ? 'w' : 'h'
  const room = Math.max(1, pixels(line.room, all[long]))
  return resized(t, line.path, ({ kids, sizes }) => {
    const i = line.after
    const both = sizes[i] + sizes[i + 1]
    const [a, b] = [kids[i], kids[i + 1]].map((k) => Math.min(least(k)[long] / room, both / 2))
    const to = Math.max(a, Math.min(both - b, sizes[i] + by / room))
    return sizes.map((s, j) => (j === i ? to : j === i + 1 ? both - to : s))
  })
}
export const evened = (t: Tree, path: number[]): Tree => resized(t, path, ({ kids }) => kids.map(() => 1 / kids.length))
/** Equal parts everywhere. */
export const even = (t: Tree): Tree => (isSplit(t) ? split(t.dir, t.kids.map(even)) : t)

/** Where in a conversation the pointer is: `x` and `y` from 0 to 1. */
export function sideAt(x: number, y: number): Side {
  const [[side, away]] = ([['left', x], ['right', 1 - x], ['top', y], ['bottom', 1 - y]] as [Side, number][]).sort((a, b) => a[1] - b[1])
  return away < 0.3 ? side : 'center'
}
