// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { budgetProblem, compareFiles, HASH_PY, parseHashOutput, parseInspect, rateOf, rsyncBytes, rsyncDir, shellDir } from './deploy.ts'
import type { LibraryFile } from './library.ts'

const f = (path: string, bytes: number): LibraryFile => ({ path, bytes, sha256: '0'.repeat(64) })
const TB4 = 4_000_000_000_000

describe('model deploy: compare', () => {
  it('reads the node listing and disk', () => {
    const st = parseInspect('where part\ndf 4000000000000 600000000000\nf 10\tconfig.json\nf 2048\tsub/model 1.safetensors\n')
    expect(st).toMatchObject({ where: 'part', sizeBytes: TB4, availBytes: 600_000_000_000 })
    expect([...st.files]).toEqual([['config.json', 10], ['sub/model 1.safetensors', 2048]])
    expect(() => parseInspect('where none\n')).toThrow(/disk size/)
  })

  it('copies what is missing or the wrong size, keeps the rest, ignores extra node files', () => {
    const list = [f('a.json', 10), f('w1.safetensors', 100), f('w2.safetensors', 100)]
    const have = new Map([['a.json', 10], ['w1.safetensors', 99], ['extra.bin', 5]])
    const { need, present } = compareFiles(list, have)
    expect(need.map((x) => x.path)).toEqual(['w1.safetensors', 'w2.safetensors'])
    expect(present.map((x) => x.path)).toEqual(['a.json'])
    expect(compareFiles(list, new Map(list.map((x) => [x.path, x.bytes]))).need).toEqual([])
  })
})

describe('model deploy: budget (D2, a fixed GB floor)', () => {
  it('allows a copy that leaves the floor free', () => {
    expect(budgetProblem('n1', { availBytes: 566_563_786_752 }, 129_572_889_810, 200)).toBeNull()
    expect(budgetProblem('n1', { availBytes: 329_572_889_810 }, 129_572_889_810, 200)).toBeNull()
    expect(budgetProblem('n1', { availBytes: 10 }, 0, 200)).toBeNull()
  })

  it('refuses a copy that would leave less than the floor, saying by how much (negative control)', () => {
    expect(budgetProblem('n1', { availBytes: 329_572_889_809 }, 129_572_889_810, 200)).toMatch(/under the 200 GB floor/)
    expect(budgetProblem('n1', { availBytes: 566_563_786_752 }, 400_000_000_000, 200)).toBe('Not enough room on n1: copying 400.0 GB would leave 166.6 GB free, under the 200 GB floor. 566.6 GB is free now.')
    expect(budgetProblem('n1', { availBytes: 100 }, 1000, 0)).toMatch(/leave 0\.0 GB free/)
  })
})

describe('model deploy: progress and results', () => {
  it('parses rsync --info=progress2 frames, with or without the B suffix', () => {
    expect(rsyncBytes('      228261888B  76% 209576786B/s    0:00:00  ')).toBe(228261888)
    expect(rsyncBytes('  1,738,313,574   1%  250.00MB/s    0:08:30 (xfr#1, to-chk=30/31)')).toBe(1738313574)
    expect(rsyncBytes('sending incremental file list')).toBeNull()
  })

  it('computes a rate over a recent window', () => {
    expect(rateOf([{ t: 0, b: 0 }])).toBeNull()
    expect(rateOf([{ t: 0, b: 0 }, { t: 20_000, b: 1e9 }, { t: 25_000, b: 2e9 }, { t: 30_000, b: 3e9 }])).toBe(2e8)
  })

  it('reads the hash check, naming failed files (negative control)', () => {
    const ok = parseHashOutput('P 100\nR ok a.json\nR ok w.safetensors\nP 200\nEND\n')
    expect(ok).toEqual({ passed: 2, failed: [], complete: true })
    const bad = parseHashOutput('R ok a.json\nR bad w 1.safetensors\nR missing w2.safetensors\nR error w3\nEND\n')
    expect(bad.failed).toEqual([{ path: 'w 1.safetensors', why: 'differs' }, { path: 'w2.safetensors', why: 'missing' }, { path: 'w3', why: 'unreadable' }])
    expect(parseHashOutput('R ok a.json\n').complete).toBe(false)
  })

  it('quotes node folders for the shell and for rsync', () => {
    expect(shellDir('~/.cache/x')).toBe(`"$HOME"/'.cache/x'`)
    expect(shellDir('/data/x')).toBe(`'/data/x'`)
    expect(rsyncDir('~/.cache/x.part')).toBe('.cache/x.part')
    expect(rsyncDir('/data/x')).toBe('/data/x')
  })
})

describe('model deploy: the check on the node', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const sha = (d: string) => createHash('sha256').update(d).digest('hex')
  /** runs the script as a node does, noting what it does to each open file: `F` write out, `D` release from memory */
  const check = (files: Record<string, string>, list: [sha: string, path: string][], refuse = false) => {
    dir = mkdtempSync(path.join(tmpdir(), 'sparkman-check-'))
    for (const [name, data] of Object.entries(files)) writeFileSync(path.join(dir, name), data)
    const note = `
import os
def note(what, fd):
    os.write(1, ('%s %s\\n' % (what, os.path.basename(os.readlink('/proc/self/fd/%d' % fd)))).encode())
    if ${refuse ? 'True' : 'False'}:
        raise OSError(22, 'refused')
os.fdatasync = lambda fd: note('F', fd)
os.posix_fadvise = lambda fd, start, length, advice: note('D' if (start, length, advice) == (0, 0, os.POSIX_FADV_DONTNEED) else '?', fd)
`
    const r = spawnSync('python3', ['-c', note + HASH_PY, dir, '1'], { input: list.map((l) => l.join('  ')).join('\n') + '\n', encoding: 'utf8' })
    expect(r.stderr).toBe('')
    return { result: parseHashOutput(r.stdout), did: r.stdout.split('\n').filter((l) => /^[FD?] /.test(l)) }
  }

  it('releases every file it read from memory, once it is on the disk, also one that differs', () => {
    const { result, did } = check({ 'a.json': 'a', 'w 1.safetensors': 'changed' }, [[sha('a'), 'a.json'], [sha('w'), 'w 1.safetensors'], [sha('x'), 'gone.bin']])
    expect(did).toEqual(['F a.json', 'D a.json', 'F w 1.safetensors', 'D w 1.safetensors'])
    expect(result).toEqual({ passed: 1, failed: [{ path: 'w 1.safetensors', why: 'differs' }, { path: 'gone.bin', why: 'missing' }], complete: true })
  })

  it('still passes a file whose memory the node does not release', () => {
    expect(check({ 'a.json': 'a' }, [[sha('a'), 'a.json']], true).result).toEqual({ passed: 1, failed: [], complete: true })
  })
})
