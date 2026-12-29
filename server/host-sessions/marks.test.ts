// @vitest-environment node
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { marksError, MarkStore } from './marks.ts'

const HOUR = 3_600_000
let dir: string
let now: number
const file = () => path.join(dir, 'marks.json')
const open = () => new MarkStore(file(), () => now)
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'marks-'))
  now = 1_800_000_000_000
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('knows what was said since somebody looked, also after a restart', () => {
  const said = (at: number, wroteAt = 0) => open().of('a', { saidAt: at, wroteAt, at }).unread
  open()
  // from before there were marks
  expect(said(now - 1)).toBeUndefined()
  expect(said(now + 1)).toBe(true)
  // whoever wrote after that has read it
  expect(said(now + 1, now + 2)).toBeUndefined()
  expect(said(now + 1, now + 1)).toBe(true)
  now += 10
  open().set('a', { seen: true })
  expect(said(now)).toBeUndefined()
  expect(said(now + 1)).toBe(true)
  expect(open().of('b', { saidAt: now, at: now }).unread).toBe(true)
  expect(statSync(file()).mode & 0o777).toBe(0o600)
})

it('pins, and puts away until something happens', () => {
  const at = now
  const marks = open()
  marks.set('a', { pinned: true })
  marks.set('a', { hidden: true })
  expect(open().of('a', { at })).toEqual({ pinned: true, hidden: true })
  expect(open().of('a', { at: at + 1 })).toEqual({ pinned: true })
  marks.set('a', { pinned: false, hidden: false })
  expect(open().of('a', { at })).toEqual({})
})

it('puts one away by itself in which nothing was said for a day, unless somebody wants it', () => {
  const marks = open()
  const empty = (hoursAgo: number) => marks.of('a', { at: now - hoursAgo * HOUR, empty: true }).hidden
  expect(empty(23)).toBeUndefined()
  expect(empty(25)).toBe(true)
  marks.set('a', { hidden: false })
  expect(empty(25)).toBeUndefined()
})

it('starts anew beside a file it can’t read', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  writeFileSync(file(), '{"since":')
  expect(open().of('a', { at: now })).toEqual({})
  expect(existsSync(`${file()}.unreadable`)).toBe(true)
  expect(warn).toHaveBeenCalledOnce()
  warn.mockRestore()
})

it('only takes marks', () => {
  expect(marksError({ pinned: true })).toBeNull()
  for (const wrong of [null, {}, { pinned: 1 }, { seen: true, hidden: 'yes' }]) expect(marksError(wrong)).not.toBeNull()
})

it('says nothing more about one version, but about the next', () => {
  open().set('a', { skip: '2.1.4' })
  expect(open().skips('a', '2.1.4')).toBe(true)
  expect(open().skips('a', '2.1.5')).toBe(false)
  expect(open().skips('b', '2.1.4')).toBe(false)
  expect(marksError({ skip: 4 })).not.toBeNull()
  expect(marksError({ skip: '2.1.4' })).toBeNull()
})
