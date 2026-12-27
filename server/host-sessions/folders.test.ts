import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { foldersLike, stillThere } from './folders.ts'
import { systemOf } from './this-host.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-folders-'))
  for (const name of ['Dashboard', 'docs', '.hidden', 'website']) mkdirSync(path.join(dir, name))
  writeFileSync(path.join(dir, 'do.txt'), '')
  symlinkSync(path.join(dir, 'website'), path.join(dir, 'down'))
  symlinkSync(path.join(dir, 'do.txt'), path.join(dir, 'dot'))
})
afterEach(() => rmSync(dir, { recursive: true }))

test('a path goes on with the folders that begin like it', async () => {
  const names = async (typed: string) => (await foldersLike(path.join(dir, typed))).map((f) => path.basename(f))
  expect(await names('d')).toEqual(['Dashboard', 'docs', 'down'])
  expect(await names('.h')).toEqual(['.hidden'])
  expect((await foldersLike(`${dir}/`)).map((f) => path.relative(dir, f))).toEqual(['', 'Dashboard', 'docs', 'down', 'website'])
  expect(await names('nothing/x')).toEqual([])
  expect(await foldersLike('docs')).toEqual([])
  expect(await foldersLike('~')).toEqual(await foldersLike(`${os.homedir()}/`))
})

test('says which folders are still there', async () => {
  expect(await stillThere([path.join(dir, 'docs'), path.join(dir, 'gone'), path.join(dir, 'do.txt')])).toEqual([path.join(dir, 'docs')])
})

test('a system goes by its short name', () => {
  expect(systemOf('linux', 'PRETTY_NAME="Ubuntu 26.04"\nVERSION_ID="26.04"\nID=ubuntu\nID_LIKE=debian\n')).toBe('ubuntu')
  expect(systemOf('linux', 'ID="opensuse-leap"')).toBe('opensuse-leap')
  expect(systemOf('linux', null)).toBe('linux')
  expect(systemOf('darwin', null)).toBe('macos')
})
