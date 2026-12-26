import { beforeEach, expect, it, vi } from 'vitest'
import { comeBack, forgetViews, keepView, lastView, type View } from './last-view'

const keep = (page: string, view: View) => keepView(page, JSON.stringify(view))
const at = ({ places, big }: ReturnType<typeof comeBack>) => {
  const id = (key: number) => places.shown.find((p) => p.key === key)?.id
  return [places.shown.map((p) => p.id).join(''), id(places.active), id(places.last), big]
}
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

it('each page has its own, and a tab prefers its own to that of another', () => {
  expect(lastView('claude')).toEqual({ open: {} })
  keep('claude', { open: { session: 'a', beside: 'b' }, active: 'b' })
  expect(lastView('claude')).toMatchObject({ open: { session: 'a', beside: 'b' }, active: 'b' })
  expect(lastView('codex')).toEqual({ open: {} })
  // the other tab writes there, too
  localStorage.setItem('sparkman.view.claude', JSON.stringify({ open: { session: 'c' } }))
  expect(lastView('claude').open.session).toBe('a')
  sessionStorage.clear()
  expect(lastView('claude').open.session).toBe('c')
  forgetViews()
  expect(lastView('claude')).toEqual({ open: {} })
})

it('comes back to the conversation somebody was in, and to the one before it', () => {
  const open = { session: 'a', beside: 'b.c.d' }
  keep('claude', { open, active: 'c', last: 'b', big: true })
  expect(at(comeBack('claude', open))).toEqual(['adbc', 'c', 'b', true])
  // another address is about something else
  expect(at(comeBack('claude', { session: 'a', beside: 'c' }))).toEqual(['ac', 'a', undefined, false])
  expect(at(comeBack('claude', { session: 'c' }))).toEqual(['c', 'c', undefined, false])
  expect(at(comeBack('claude', {}))).toEqual(['', undefined, undefined, false])
})

it('what was stored can be anything', () => {
  localStorage.setItem('sparkman.view.claude', 'not JSON')
  expect(lastView('claude')).toEqual({ open: {} })
  localStorage.setItem('sparkman.view.claude', JSON.stringify({ open: { session: 3, beside: 'x.x' }, active: 'gone' }))
  expect(lastView('claude').open).toEqual({ session: 'x', beside: undefined })
  expect(at(comeBack('claude', { session: 'x' }))).toEqual(['x', 'x', undefined, false])
  const blocked = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('SecurityError')
  })
  expect(lastView('claude')).toEqual({ open: {} })
  blocked.mockRestore()
})
