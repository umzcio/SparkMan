import { expect, it } from 'vitest'
import { besides, follow, look, MOST, NOWHERE, openFrom, replace, seen, without, type Places } from './split'

const at = (p: Places) => [p.shown.map((s) => `${s.key}${s.id}`).join(' '), p.shown.find((s) => s.key === p.active)?.id]

it('openFrom reads the address', () => {
  expect(openFrom({ session: 'a', beside: 'b' })).toEqual({ session: 'a', beside: 'b' })
  expect(openFrom({ session: 'a', beside: 'a' })).toEqual({ session: 'a', beside: undefined })
  expect(openFrom({ beside: 'b' })).toEqual({ session: 'b', beside: undefined })
  expect(openFrom({ session: 3, beside: '' })).toEqual({ session: undefined, beside: undefined })
  expect(openFrom({ session: 'a', beside: 'b.c.a.b.d.e' })).toEqual({ session: 'a', beside: 'b.c.d' })
})

it('a conversation keeps its place while another comes and goes', () => {
  const a = follow(NOWHERE, { session: 'a' })
  expect(at(a)).toEqual(['1a', 'a'])
  expect(follow(a, { session: 'a' })).toBe(a)
  // the new one is what somebody goes on with
  const ab = follow(a, besides(a, 'b', 2))
  expect(at(ab)).toEqual(['1a 2b', 'b'])
  // the left one closes: the right one stays what it is, and Back brings the left one again
  const b = follow(ab, without(ab, 'a'))
  expect(at(b)).toEqual(['2b', 'b'])
  expect(at(follow(b, { session: 'a', beside: 'b' }))).toEqual(['3a 2b', 'a'])
  expect(at(follow(ab, without(ab, 'b')))).toEqual(['1a', 'a'])
  expect(at(follow(ab, {}))).toEqual(['', undefined])
})

it('of two that open together the first one is active', () => {
  expect(at(follow(NOWHERE, { session: 'a', beside: 'b' }))).toEqual(['1a 2b', 'a'])
})

it('another conversation in the same place doesn’t change which one is active', () => {
  const ab = follow(follow(NOWHERE, { session: 'a' }), { session: 'a', beside: 'b' })
  expect(at(follow(ab, replace(ab, 'a', 'c')))).toEqual(['1c 2b', 'b'])
  expect(at(follow(ab, replace(ab, 'b', 'c')))).toEqual(['1a 2c', 'c'])
  // it turned into the one on the other side
  expect(replace(ab, 'a', 'b')).toEqual({ session: 'b', beside: undefined })
})

it('where only two have room, a third one takes the place of the one that isn’t active', () => {
  const ab = follow(follow(NOWHERE, { session: 'a' }), { session: 'a', beside: 'b' })
  expect(besides(ab, 'c', 2)).toEqual({ session: 'c', beside: 'b' })
  const cb = follow(look(ab, 'c'), besides(ab, 'c', 2))
  expect(at(cb)).toEqual(['1c 2b', 'c'])
  expect(at(look(cb, 'b'))).toEqual(['1c 2b', 'b'])
  expect(look(cb, 'c')).toBe(cb)
  expect(besides({ ...ab, active: 1 }, 'c', 2)).toEqual({ session: 'a', beside: 'c' })
  expect(besides(NOWHERE, 'c', 2)).toEqual({ session: 'c', beside: undefined })
})

const four = () => ['b', 'c', 'd'].reduce((p, id) => follow(p, besides(p, id, MOST)), follow(NOWHERE, { session: 'a' }))

it('up to four, each new one behind the others', () => {
  const abcd = four()
  expect(at(abcd)).toEqual(['1a 2b 3c 4d', 'd'])
  expect(besides(follow(NOWHERE, { session: 'a' }), 'b', MOST)).toEqual({ session: 'a', beside: 'b' })
  expect(at(follow(abcd, replace(abcd, 'd', 'e')))).toEqual(['1a 2b 3c 4e', 'e'])
})

it('when one of four closes, the last one takes its place and the others stay', () => {
  const abcd = four()
  expect(without(abcd, 'a')).toEqual({ session: 'd', beside: 'b.c' })
  expect(without(abcd, 'b')).toEqual({ session: 'a', beside: 'd.c' })
  expect(without(abcd, 'd')).toEqual({ session: 'a', beside: 'b.c' })
  // each keeps its key, and with it what was being written; the one used before goes on
  const dbc = follow(abcd, without(abcd, 'a'))
  expect(at(dbc)).toEqual(['4d 2b 3c', 'd'])
  expect(at(follow(look(dbc, 'b'), without(dbc, 'b')))).toEqual(['4d 3c', 'd'])
})

it('where two have room, the active one is on screen with the one used before it', () => {
  const abcd = look(look(four(), 'b'), 'c')
  const ids = (room: number) => seen(abcd, room).map((p) => p.id).join('')
  expect([ids(1), ids(2), ids(MOST)]).toEqual(['c', 'bc', 'abcd'])
  // a new one takes the place of the other one on screen
  expect(besides(abcd, 'e', 2)).toEqual({ session: 'a', beside: 'e.c.d' })
  expect(seen(NOWHERE, 2)).toEqual([])
})
