import { expect, it } from 'vitest'
import { instead, place, usual, without, write } from './layout'
import { follow, look, NOWHERE, openFrom, order, toOpen, treeOf, type Places } from './split'

const at = (p: Places) => [p.shown.map((s) => `${s.key}${s.id}`).join(' '), p.shown.find((s) => s.key === p.active)?.id]
const AB = { session: 'a', beside: 'b' }
const ab = () => follow(follow(NOWHERE, { session: 'a' }), AB)

it('openFrom reads the address', () => {
  expect(openFrom(AB)).toEqual(AB)
  expect(openFrom({ session: 'a', beside: 'a' })).toEqual({ session: 'a', beside: undefined })
  expect(openFrom({ beside: 'b' })).toEqual({ session: 'b', beside: undefined })
  expect(openFrom({ session: 3, beside: '' })).toEqual({ session: undefined, beside: undefined })
  expect(openFrom({ session: 'a', beside: 'b.c.a.b.d.e.f.g' })).toEqual({ session: 'a', beside: 'b.c.d.e.f' })
  expect(openFrom({ ...AB, layout: 'c2.500.0.500.1' })).toEqual({ ...AB, layout: 'c2.500.0.500.1' })
  // one that isn't about these is left out
  expect(openFrom({ ...AB, layout: 'c3.1.0.1.1.1.2' })).toEqual(AB)
  expect(openFrom({ session: 'a', layout: '0' })).toEqual({ session: 'a', beside: undefined })
})

it('the address says how they share the screen only when somebody chose', () => {
  for (const open of [{}, { session: 'a' }, AB, { session: 'a', beside: 'b.c' }]) expect(openFrom({ ...toOpen(treeOf(open)) })).toEqual(openFrom(open))
  const chosen = place(usual(['a', 'b']), 'c', 'a', 'bottom')
  const open = toOpen(chosen)
  expect(open).toEqual({ session: 'a', beside: 'c.b', layout: 'r2.500.c2.500.0.500.1.500.2' })
  expect(write(treeOf(open)!)).toBe(write(chosen))
  // four from an older address are where they were, and stay there
  const four = treeOf({ session: 'a', beside: 'b.c.d' })
  expect(toOpen(four)).toMatchObject({ session: 'a', beside: 'd.b.c' })
  expect(treeOf(toOpen(four))).toEqual(four)
})

it('a conversation keeps its place while another comes and goes', () => {
  const a = follow(NOWHERE, { session: 'a' })
  expect(at(a)).toEqual(['1a', 'a'])
  expect(follow(a, { session: 'a' })).toBe(a)
  // the new one is what somebody goes on with
  const both = follow(a, AB)
  expect(at(both)).toEqual(['1a 2b', 'b'])
  // the left one closes: the right one stays what it is, and Back brings the left one again
  const b = follow(both, toOpen(without(treeOf(AB), 'a')))
  expect(at(b)).toEqual(['2b', 'b'])
  expect(at(follow(b, AB))).toEqual(['3a 2b', 'a'])
  expect(at(follow(both, {}))).toEqual(['', undefined])
  // it only moves
  expect(at(follow(both, toOpen(place(treeOf(AB), 'a', 'b', 'bottom'))))).toEqual(['2b 1a', 'b'])
})

it('of two that open together the first one is active', () => {
  expect(at(follow(NOWHERE, AB))).toEqual(['1a 2b', 'a'])
})

it('another conversation in the same place doesn’t change which one is active', () => {
  const to = (from: string, id: string) => toOpen(instead(treeOf(AB)!, from, id))
  expect(at(follow(ab(), to('a', 'c')))).toEqual(['1c 2b', 'b'])
  expect(at(follow(ab(), to('b', 'c')))).toEqual(['1a 2c', 'c'])
  expect(at(follow(look(ab(), 'c'), to('a', 'c')))).toEqual(['1c 2b', 'c'])
  expect(look(ab(), 'b')).toEqual(ab())
})

it('those used last come first', () => {
  const abcd = follow(NOWHERE, { session: 'a', beside: 'b.c.d' })
  // the fourth one is below the first
  expect(order(abcd).join('')).toBe('adbc')
  expect(order(look(look(abcd, 'b'), 'd')).join('')).toBe('dbac')
  expect(order(NOWHERE)).toEqual([])
})
