import { expect, it } from 'vitest'
import { grouped, ago, arrange, FEW, toRows, type Row } from './arrange'
import { idOn, whereIs } from './on-host'
import type { OtherHost, PastSession, SessionSummary, TerminalSession } from './protocol'

const terminal = (id: string, more: Partial<TerminalSession> = {}): TerminalSession => ({ id, title: id, profile: 'claude', cwd: '/srv', state: 'idle', since: 100, subagents: 0, taking: false, ...more })
const own = (id: string, more: Partial<SessionSummary> = {}): SessionSummary => ({ id, title: id, cwd: '/srv', model: null, mode: 'default', state: 'idle', createdAt: 1, updatedAt: 50, costUsd: 0, showThinking: true, options: {}, ...more })
const past = (id: string, updatedAt = 10, more: Partial<PastSession> = {}): PastSession => ({ id, title: id, cwd: '/srv', profile: 'claude', updatedAt, ...more })
const ids = (rows: Row[]) => rows.map((r) => r.id).join()

it('goes by what a session does, not by where it runs', () => {
  const rows = toRows('claude', 
    [terminal('t-idle'), terminal('t-works', { state: 'working' }), terminal('t-asks', { state: 'waiting', since: 30 }), terminal('t-job', { state: 'background' }), terminal('t-agents', { subagents: 2 })],
    [own('o-idle'), own('o-asks', { state: 'running', asks: true, line: { kind: 'asks', text: 'OK?', at: 20 } }), own('a-works', { state: 'running', since: 5 })],
    [past('p')],
  )
  const { needs, working, recent } = arrange(rows)
  expect([ids(needs), ids(working), ids(recent)]).toEqual(['o-asks,t-asks', 'a-works,t-agents,t-job,t-works', 't-idle,o-idle,p'])
  expect(rows.filter((r) => r.busy).map((r) => r.id)).toEqual(['t-works', 'o-asks', 'a-works'])
  expect(rows.find((r) => r.id === 'a-works')?.at).toBe(5)
})

it('has one once that is on its way from a terminal to here', () => {
  expect(toRows('claude', [terminal('a')], [own('a')], [past('a')]).map((r) => r.where)).toEqual(['terminal'])
})

it('takes a folder with a slash at its end for the same one', () => {
  const rows = toRows('claude', [], [], [past('a', 3, { cwd: '/srv/docs/' }), past('b', 2, { cwd: '/srv/docs' }), past('c', 1, { cwd: '/' })])
  expect(grouped(rows, 'project').map((g) => [g.title, ids(g.rows)])).toEqual([['docs', 'a,b'], ['/', 'c']])
})

it('keeps the pinned ones together by name, whether they work or not, except one that waits for somebody', () => {
  const rows = toRows('claude', [terminal('d-works', { state: 'working', pinned: true }), terminal('c-asks', { state: 'waiting', pinned: true }), terminal('b-works', { state: 'working' })], [], [past('z-old', 1, { pinned: true }), past('a-old', 2, { pinned: true }), past('x', 9), past('gone', 3, { pinned: true, hidden: true })])
  const { needs, pinned, working, recent, hidden } = arrange(rows)
  expect([needs, pinned, working, recent].map(ids)).toEqual(['c-asks', 'a-old,d-works,z-old', 'b-works', 'x'])
  expect([hidden, ids(arrange(rows, { hidden: true }).pinned)]).toEqual([1, 'a-old,d-works,gone,z-old'])
})

it('groups by project, by host, or not at all', () => {
  const at = (id: string, cwd: string, more = {}) => ({ ...toRows('claude', [], [], [past(id, 1)])[0], cwd, ...more })
  const rows = [at('a', '/srv/docs'), at('b', '/srv/tools'), at('c', '/srv/docs'), at('d', '/srv/tools'), at('e', '/home/me/docs')]
  const shape = (by: 'project' | 'host' | 'time') => grouped(rows, by, 'home-server').map((g) => [g.title, ids(g.rows)])
  // the same name twice: the whole path
  expect(shape('project')).toEqual([['/srv/docs', 'a,c'], ['tools', 'b,d'], ['/home/me/docs', 'e']])
  expect(shape('host')).toEqual([['home-server', 'a,b,c,d,e']])
  expect(shape('time')).toEqual([['Recent', 'a,b,c,d,e']])
})

it('leaves out older ones and those put away, but never one that is open, new or still in a terminal', () => {
  const many = Array.from({ length: FEW + 6 }, (_, i) => past(`p${i}`, 1000 - i, i === FEW + 1 ? { pinned: true } : i === FEW + 2 ? { unread: true } : i === 0 || i === 1 ? { hidden: true } : {}))
  const rows = toRows('claude', [terminal('t', { since: 1 })], [], many)
  const { pinned, recent, older, hidden } = arrange(rows, { open: ['p1', `p${FEW + 5}`] })
  expect(ids(pinned)).toBe(`p${FEW + 1}`)
  // the open one although it was put away, then the first few, the new one, and the other open one
  expect(ids(recent)).toBe([...Array.from({ length: FEW }, (_, i) => `p${i + 1}`), `p${FEW + 2}`, `p${FEW + 5}`, 't'].join())
  expect([older, hidden]).toEqual([2, 2])
  expect(arrange(rows, { all: true }).recent).toHaveLength(FEW + 4)
  expect(arrange(rows, { all: true, hidden: true }).recent).toHaveLength(FEW + 6)
})

it('finds by name, line, folder, login and tmux, also what was put away', () => {
  const rows = toRows('claude', [terminal('docs', { tmux: { session: 'guide', pane: '%1' }, profile: 'claude-work' })], [], [past('old', 1, { hidden: true, cwd: '/srv/evals', line: { kind: 'said', text: 'All 41 links work.', at: 1 } }), past('else')])
  const found = (find: string) => ids(arrange(rows, { find }).recent)
  expect([found('GUIDE'), found('work'), found('links evals'), found('docs links'), found(' ')]).toEqual(['docs', 'docs,old', 'old', '', 'docs,else'])
})

it('says how long ago in as little room as there is', () => {
  const [m, h] = [60_000, 3_600_000]
  expect([30_000, m, 59 * m, h, 23 * h, 24 * h, 75 * 24 * h, -m].map((t) => ago(0, t))).toEqual(['now', '1m', '59m', '1h', '23h', '1d', '75d', 'now'])
})

const garage: OtherHost = { id: 'garage', name: 'garage-box', os: 'debian', online: true }

it('tells sessions on another machine apart, also by the same id', () => {
  const rows = [...toRows('claude', [], [own('a')], []), ...toRows('claude', [], [own('a', { state: 'running' })], [], garage)]
  expect(ids(rows)).toBe('a,garage~a')
  expect(whereIs('garage~a')).toEqual({ host: 'garage', id: 'a' })
  expect(whereIs('a')).toEqual({ id: 'a' })
  expect(idOn(undefined, 'a')).toBe('a')
  expect(ids(arrange(rows, { find: 'garage-box' }).working)).toBe('garage~a')
})

it('waits for nothing on a machine that is offline', () => {
  const [row] = toRows('claude', [terminal('a', { state: 'waiting', subagents: 2 })], [], [], { ...garage, online: false })
  expect(row).toMatchObject({ state: 'recent', busy: false, agents: 0 })
})

it('has a project once, on however many machines it is, and every machine', () => {
  const rows = [
    ...toRows('claude', [], [own('here', { cwd: '/srv/site', updatedAt: 5 })], []),
    ...toRows('claude', [], [own('there', { cwd: '/home/site', updatedAt: 9 }), own('one', { cwd: '/a/docs' }), own('two', { cwd: '/b/docs' })], [], garage),
  ]
  const recent = arrange(rows).recent
  expect(grouped(recent, 'project').map((g) => [g.key, g.title, ids(g.rows)])).toEqual([
    ['/a/docs', '/a/docs', 'garage~one'],
    ['/b/docs', '/b/docs', 'garage~two'],
    ['/srv/site', 'site', 'garage~there,here'],
  ])
  const attic = { ...garage, id: 'attic', name: 'attic', online: false }
  expect(grouped(recent, 'host', 'home', [garage, attic]).map((g) => [g.key, g.title, g.rows.length])).toEqual([['host:garage', 'garage-box', 3], ['host', 'home', 1], ['host:attic', 'attic', 0]])
})
