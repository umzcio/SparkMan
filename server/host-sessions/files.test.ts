import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pictureType, safeName, saveAttachments, splitFiles, withFiles } from './files.ts'

describe('attached files', () => {
  let dir: string
  beforeEach(() => {
    dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'files-')), 's1')
  })
  afterEach(() => rmSync(path.dirname(dir), { recursive: true, force: true }))
  const b64 = (s: string) => Buffer.from(s).toString('base64')

  it('makes a name out of anything', () => {
    expect(['../../etc/passwd', 'C:\\x\\a b.csv', '.bashrc', 'a\nb`$(x)`.txt', '..', ''].map(safeName)).toEqual(['passwd', 'a b.csv', 'bashrc', 'a_b__(x)_.txt', 'file', 'file'])
    expect(safeName(`${'x'.repeat(300)}.log`)).toBe(`${'x'.repeat(180)}.log`)
    // half of a character breaks the address of the file, and with it the chat
    expect(safeName('a\ud83d.txt')).toBe('a_.txt')
    expect(() => encodeURIComponent(safeName(`${'x'.repeat(179)}😀.pdf`))).not.toThrow()
  })

  it('keeps every file, for this user only, and never replaces one', () => {
    const one = saveAttachments(dir, [{ mediaType: 'image/png', data: b64('p') }], [{ name: 'a.csv', data: b64('1,2') }])
    const two = saveAttachments(dir, [{ mediaType: 'image/png', data: b64('q') }], [{ name: 'x/a.csv', data: b64('3,4') }])
    expect([one.pictures, two.pictures]).toEqual([['picture.png'], ['picture-2.png']])
    expect(two.files).toEqual([{ name: 'a-2.csv', size: 3, path: path.join(dir, 'a-2.csv') }])
    expect(readFileSync(one.files[0].path, 'utf8')).toBe('1,2')
    expect(statSync(one.files[0].path).mode & 0o777).toBe(0o600)
  })

  it('saves names that are too long for the disk under shorter ones', () => {
    for (const name of [`${'報'.repeat(90)}.pdf`, `x.${'報'.repeat(90)}`]) {
      const names = [1, 2].map(() => saveAttachments(dir, [], [{ name, data: b64('1') }]).files[0].name)
      expect(names[0]).not.toBe(names[1])
    }
  })

  it('tells the agent where they are, and finds them in the message again', () => {
    const { files } = saveAttachments(dir, [], [{ name: 'my notes (1).csv', data: b64('1,2') }])
    const message = withFiles('Sum this up', files)
    expect(message).toContain(files[0].path)
    expect(splitFiles(message)).toEqual({ text: 'Sum this up', files: [{ name: 'my notes (1).csv', size: 3 }] })
    expect(splitFiles(withFiles('', files)).text).toBe('')
    // the way a terminal names a file
    expect(withFiles('Sum this up', files, true)).toContain(`- @"${files[0].path}" (3 bytes)`)
    expect(splitFiles(withFiles('Sum this up', files, true))).toEqual(splitFiles(message))
    const quoted = 'Attached files, saved on this host: is what it says'
    expect(splitFiles(quoted)).toEqual({ text: quoted, files: [] })
  })

  it('shows only pictures in the page', () => {
    expect(['a.PNG', 'b.jpg', 'c.svg', 'd.html', 'e'].map(pictureType)).toEqual(['image/png', 'image/jpeg', undefined, undefined, undefined])
  })
})
