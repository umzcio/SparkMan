import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Finder } from './finder'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('asks for many names at once, and again for one whose file came later', async () => {
  const there: Record<string, string> = { 'a.md': '/srv/a.md' }
  const ask = vi.fn(async (names: string[]) => Object.fromEntries(names.flatMap((n) => (there[n] ? [[n, there[n]]] : []))))
  const finder = new Finder(ask)
  const told = vi.fn()
  finder.subscribe(told)
  for (const name of ['a.md', 'b.md', 'a.md']) finder.look(name)
  await vi.advanceTimersByTimeAsync(50)
  expect(ask.mock.calls).toEqual([[['a.md', 'b.md']]])
  expect([finder.path('a.md'), finder.path('b.md'), told.mock.calls.length]).toEqual(['/srv/a.md', undefined, 1])

  // it is written a moment later
  there['b.md'] = '/srv/b.md'
  for (let i = 0; i < 3; i++) finder.look('b.md')
  finder.look('a.md')
  await vi.advanceTimersByTimeAsync(2100)
  expect(ask.mock.calls.slice(1)).toEqual([[['b.md']]])
  expect(finder.path('b.md')).toBe('/srv/b.md')
})

it('asks in parts, and leaves names alone when nobody answers', async () => {
  const ask = vi.fn(async () => Promise.reject(new Error('gone')))
  const finder = new Finder(ask)
  finder.look('a.md')
  await vi.advanceTimersByTimeAsync(50)
  expect(finder.path('a.md')).toBeUndefined()
  // the next time it is named counts again
  finder.look('a.md')
  await vi.advanceTimersByTimeAsync(50)
  expect(ask).toHaveBeenCalledTimes(2)
  const all = vi.fn(async (_names: string[]) => ({}))
  const many = new Finder(all)
  for (let i = 0; i < 150; i++) many.look(`${i}.md`)
  await vi.advanceTimersByTimeAsync(50)
  expect(all.mock.calls.map(([names]) => names.length)).toEqual([100, 50])
})
