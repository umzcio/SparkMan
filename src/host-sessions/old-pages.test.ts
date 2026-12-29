import { beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => {
  localStorage.clear()
  vi.resetModules()
})
const saved = () => JSON.parse(localStorage.getItem('sparkman.session-list.view') ?? 'null') as unknown

it('knows the pages the agents had', async () => {
  const { pageOf } = await import('./old-pages')
  expect(['/claude', '/codex', '/omp', '/antigravity', '/kimi', '/grok', '/logs', '/claude/x', '/'].map(pageOf)).toEqual(['/sparkcode', '/sparkcode', '/sparkcode', '/sparkcode', '/sparkcode', '/sparkcode', '/logs', '/claude/x', '/'])
})

it('leads to the same conversation, or to the list of that agent', async () => {
  const { toSparkCode } = await import('./old-pages')
  const went = (fn: () => never) => {
    try {
      return fn()
    } catch (to) {
      return (to as { options: unknown }).options
    }
  }
  expect(went(() => toSparkCode('codex', { session: 'a', beside: 'b' }))).toMatchObject({ to: '/sparkcode', search: { session: 'a', beside: 'b' }, replace: true })
  expect(saved()).toBeNull()
  expect(went(() => toSparkCode('codex', {}))).toMatchObject({ to: '/sparkcode' })
  expect(saved()).toEqual({ sort: 'project', agents: ['codex'], host: null, closed: [] })
})

it('takes only what it knows from storage', async () => {
  localStorage.setItem('sparkman.session-list.view', '{"sort":"size","agents":["omp","emacs"],"closed":["/srv",3]}')
  const { keepListView } = await import('./list-view')
  keepListView({})
  expect(saved()).toEqual({ sort: 'project', agents: ['omp'], host: null, closed: ['/srv'] })
})
