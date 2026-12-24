// @vitest-environment node
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { describe as about, PastSessions } from './past.ts'
import { createFakeProfiles } from './profiles.ts'

let home: string
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'sparkman-past-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const id = (n: number) => `7d1f0a52-3c1e-4b7a-9f55-0c2b6f1d0c0${n}`
const said = (text: string, more: object = {}) => ({ type: 'user', entrypoint: 'cli', cwd: '/srv/a', message: { role: 'user', content: text }, ...more })
const answer = { type: 'assistant', entrypoint: 'cli', cwd: '/srv/a/deeper', message: { role: 'assistant', content: [] } }
const lines = (...l: object[]) => l.map((x) => `${JSON.stringify(x)}\n`).join('')
function write(n: number, minutesAgo: number, text: string, history = '.claude') {
  const dir = path.join(home, history, 'projects', '-srv-a')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${id(n)}.jsonl`)
  appendFileSync(file, text)
  const at = new Date(Date.now() - minutesAgo * 60_000)
  utimesSync(file, at, at)
}

it('names a session by what it was named, else by its first message', () => {
  const chat = [said('<command-name>/clear</command-name>'), said('note', { isMeta: true }), said('Fix  the\nfan'), answer]
  expect(about(lines(...chat))).toEqual({ title: 'Fix the fan', cwd: '/srv/a' })
  expect(about(lines(...chat, { type: 'ai-title', aiTitle: 'Fan fix' }))?.title).toBe('Fan fix')
  expect(about(lines(...chat), lines({ type: 'custom-title', customTitle: 'old' }, { type: 'custom-title', customTitle: 'fans' }, { type: 'ai-title', aiTitle: 'Fan fix' }))?.title).toBe('fans')
  // the parts begin and end in the middle of a line
  expect(about(`${lines(...chat)}{"type":"custom-ti`, `le"}\n${lines({ type: 'custom-title', customTitle: 'fans' })}`)?.title).toBe('fans')
})

it('leaves out what a program ran, and what nobody got an answer in', () => {
  expect(about(lines(said('hi', { entrypoint: 'sdk-ts' }), { ...answer, entrypoint: 'sdk-ts' }))).toBeNull()
  expect(about(lines(said('hi', { entrypoint: 'sdk-ts' }), answer))).not.toBeNull()
  expect(about(lines(said('hi')))).toBeNull()
  expect(about('')).toBeNull()
})

it('finds the answer and the name behind very long lines', () => {
  const past = new PastSessions(createFakeProfiles(home))
  const long = (kb: number) => ({ type: 'attachment', cwd: '/srv/a', entrypoint: 'cli', data: 'x'.repeat(kb * 1024) })
  write(1, 2, lines(said('short'), long(90), answer, long(90)))
  write(2, 1, lines(said('long'), long(400), answer, long(900), { type: 'ai-title', aiTitle: 'A long one' }, long(100)))
  expect(past.list(() => false).map((s) => s.title)).toEqual(['A long one', 'short'])
})

it('lists every history once, the last ones first, and notices changes', () => {
  const past = new PastSessions(createFakeProfiles(home))
  write(1, 50, lines(said('one'), answer))
  write(2, 10, lines(said('two'), answer))
  write(3, 30, lines(said('three'), answer), '.claude-guest')
  write(4, 5, lines(said('four'), answer))
  const list = () => past.list((x) => x === id(4)).map((s) => [s.title, s.profile])
  expect(list()).toEqual([['two', 'claude'], ['three', 'claude-guest'], ['one', 'claude']])
  write(1, 1, lines({ type: 'custom-title', customTitle: 'uno' }))
  rmSync(path.join(home, '.claude/projects/-srv-a', `${id(2)}.jsonl`))
  expect(list()).toEqual([['uno', 'claude'], ['three', 'claude-guest']])
})
