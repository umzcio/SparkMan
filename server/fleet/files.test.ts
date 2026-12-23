// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FileHelper } from './files.ts'

let dir: string
let helper: FileHelper
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sparkman-files-'))
  helper = new FileHelper({ read: 400 })
  // opening a pipe nobody writes to doesn't return, like a file on a network mount that went away
  execFileSync('mkfifo', [path.join(dir, 'never')])
  writeFileSync(path.join(dir, 'a.log'), 'héllo\n')
})
afterEach(() => {
  helper.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('FileHelper', () => {
  it('reads files in another process', async () => {
    mkdirSync(path.join(dir, 'b.log'))
    const file = path.join(dir, 'a.log')
    expect(await helper.info(file)).toMatchObject({ file, bytes: 7 })
    expect(new TextDecoder().decode(await helper.read(file, 1, 3))).toBe('él')
    expect(await helper.times(path.join(dir, '*.log'))).toHaveLength(1)
    expect(await Promise.all([dir, path.join(dir, 'nope'), path.join(dir, 'never')].map((f) => helper.info(f)))).toEqual([null, null, null])
    await expect(helper.read(path.join(dir, 'nope'), 0, 1)).rejects.toThrow('ENOENT')
  })

  it('gives up on a file that never answers, and goes on with the others', async () => {
    const never = helper.read(path.join(dir, 'never'), 0, 1)
    const [failed, during] = await Promise.all([never.catch((e: Error) => e.message), helper.times(path.join(dir, '*.log'))])
    expect(failed).toContain('never doesn’t answer')
    expect(during).toHaveLength(1)
    expect(await helper.info(path.join(dir, 'a.log'))).toMatchObject({ bytes: 7 })
    // what was waiting when another call was given up on is asked again
    const slow = new FileHelper({ read: 400, info: 5_000 })
    const hangs = expect(slow.read(path.join(dir, 'never'), 0, 1)).rejects.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 395))
    expect(await slow.info(path.join(dir, 'a.log'))).toMatchObject({ bytes: 7 })
    await hangs
    slow.close()
  })

  it('fails what was asked when it is closed', async () => {
    const asked = helper.read(path.join(dir, 'never'), 0, 1)
    helper.close()
    await expect(asked).rejects.toThrow('closed')
  })
})
