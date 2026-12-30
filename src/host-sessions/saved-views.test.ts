import { describe, expect, it } from 'vitest'
import type { Row } from './arrange'
import { nameFor, openNow, sameView, stateOf, tabKey, tmuxIn } from './saved-views'

const row = (id: string, more: Partial<Row> = {}): Row => ({ agent: 'claude', id, title: id.toUpperCase(), cwd: '/srv', where: 'terminal', state: 'recent', busy: false, at: 0, agents: 0, unread: false, pinned: false, hidden: false, fork: false, ...more })

describe('saved views', () => {
  it('are the same with other sizes, not with other places', () => {
    const two = { session: 'a', beside: 'b' }
    expect(sameView(two, { ...two, layout: 'r2.700.0.300.1' })).toBe(true)
    expect(sameView(two, { ...two, layout: 'c2.500.0.500.1' })).toBe(false)
    expect(sameView(two, { session: 'b', beside: 'a' })).toBe(false)
    expect(sameView(two, { session: 'a' })).toBe(false)
    expect(sameView(two, {})).toBe(false)
    expect(sameView({ session: 'a', beside: 'b.c' }, { session: 'a', beside: 'b.c', layout: 'r2.600.0.400.c2.300.1.700.2' })).toBe(true)
  })

  it('stay with a tmux session when another conversation goes on in it', () => {
    const view = { open: { session: 'a', beside: 'far~b', layout: 'r2.700.0.300.1' }, tmux: { a: 'docs', 'far~b': 'docs' } }
    const there = [row('a', { tmux: 'docs' }), row('far~b', { tmux: 'docs' })]
    expect(openNow(view, there)).toEqual(view.open)
    // nothing is known yet
    expect(openNow(view, [])).toEqual(view.open)
    const after = [row('a', { where: 'ended' }), row('a2', { tmux: 'docs' }), row('far~b', { tmux: 'docs' })]
    expect(openNow(view, after)).toEqual({ ...view.open, session: 'a2' })
    expect(openNow(view, after.slice(1))).toEqual({ ...view.open, session: 'a2' })
    // another agent in it, two that could be meant, or one that goes on elsewhere
    expect(openNow(view, [row('a', { where: 'ended' }), row('x', { agent: 'codex', tmux: 'docs' })]).session).toBe('a')
    expect(openNow(view, [...after, row('a3', { tmux: 'docs' })]).session).toBe('a')
    expect(openNow(view, [row('a', { where: 'here' }), row('a2', { tmux: 'docs' })]).session).toBe('a')
    // never the same one twice
    expect(openNow({ open: { session: 'a', beside: 'a2' }, tmux: { a: 'docs' } }, after)).toEqual({ session: 'a', beside: 'a2' })
    expect(tmuxIn(view.open, [row('a', { tmux: 'new' })], view.tmux)).toEqual({ a: 'new', 'far~b': 'docs' })
    expect(tmuxIn(view.open, [row('a')], {})).toEqual({})
  })

  it('say what is the matter in them, and have a name', () => {
    const [needs, news, works, both] = [row('n', { state: 'needs' }), row('u', { unread: true }), row('w', { state: 'working' }), row('b', { state: 'working', unread: true })]
    expect([[], [works, both], [works, news], [news, works, needs]].map(stateOf)).toEqual(['quiet', 'working', 'new', 'needs'])
    const rows = [needs, news, row('l', { title: 'long '.repeat(20) })]
    expect(nameFor({ session: 'n', beside: 'u' }, rows)).toBe('N + U')
    expect(nameFor({ session: 'n', beside: 'u.l' }, rows)).toBe('N + 2 more')
    expect(nameFor({ session: 'l' }, rows)).toHaveLength(40)
  })

  it('have keys', () => {
    const key = (code: string, more: object, cmd = false) => tabKey({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, code, ...more }, cmd)
    expect(key('Digit3', { ctrlKey: true })).toBe(3)
    expect(key('Digit3', { metaKey: true }, true)).toBe(3)
    expect(key('Digit3', { metaKey: true })).toBeNull()
    for (const [code, more] of [['Digit0', { ctrlKey: true }], ['Digit1', {}], ['Digit1', { ctrlKey: true, altKey: true }], ['Digit1', { ctrlKey: true, shiftKey: true }], ['KeyA', { ctrlKey: true }]] as const) expect(key(code, more, true)).toBeNull()
  })
})
