import { expect, it } from 'vitest'
import { besides, follow, look, NOWHERE, openFrom, replace, without, type Places } from './split'

const at = (p: Places) => [p.shown.map((s) => `${s.key}${s.id}`).join(' '), p.shown.find((s) => s.key === p.active)?.id]

it('openFrom reads the address', () => {
  expect(openFrom({ session: 'a', beside: 'b' })).toEqual({ session: 'a', beside: 'b' })
  expect(openFrom({ session: 'a', beside: 'a' })).toEqual({ session: 'a', beside: undefined })
  expect(openFrom({ beside: 'b' })).toEqual({ session: 'b', beside: undefined })
  expect(openFrom({ session: 3, beside: '' })).toEqual({ session: undefined, beside: undefined })
})

it('a conversation keeps its place while another comes and goes', () => {
  const a = follow(NOWHERE, { session: 'a' })
  expect(at(a)).toEqual(['1a', 'a'])
  expect(follow(a, { session: 'a' })).toBe(a)
  // the new one is what somebody goes on with
  const ab = follow(a, besides(a, 'b'))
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

it('a third one takes the place of the one that isn’t active', () => {
  const ab = follow(follow(NOWHERE, { session: 'a' }), { session: 'a', beside: 'b' })
  expect(besides(ab, 'c')).toEqual({ session: 'c', beside: 'b' })
  const cb = follow(look(ab, 'c'), besides(ab, 'c'))
  expect(at(cb)).toEqual(['1c 2b', 'c'])
  expect(at(look(cb, 'b'))).toEqual(['1c 2b', 'b'])
  expect(look(cb, 'c')).toBe(cb)
  expect(besides({ ...ab, active: 1 }, 'c')).toEqual({ session: 'a', beside: 'c' })
  expect(besides(NOWHERE, 'c')).toEqual({ session: 'c', beside: undefined })
})
