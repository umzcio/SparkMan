// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { keyOf, Library, nodeDirFor, parseHashList, parseIndex, pathOf, type LibraryConfig } from './library.ts'

const A = 'a'.repeat(64)
const B = 'B'.repeat(64)
const HF_KEY = 'Fam__hub__models--org--Name-1__snapshots__0123abcd'
const CFG: LibraryConfig = { host: 'u@lib', root: '/lib', sumsDir: '/lib/.sums', mount: '/mnt/lib', sshKeyPath: '/k', minFreeGB: 200, minFreeGBByNode: { n2: 50 } }

describe('library reader', () => {
  it('parses sha256sum lists, text or binary marker, ./ prefixes dropped', () => {
    expect(parseHashList(`${A}  config.json\n${B} *./sub/model-00001.safetensors\n\n`)).toEqual([
      { sha256: A, path: 'config.json' },
      { sha256: 'b'.repeat(64), path: 'sub/model-00001.safetensors' },
    ])
    expect(parseHashList(`${A}  name with space.txt`)[0].path).toBe('name with space.txt')
  })

  it('rejects malformed lists (negative control)', () => {
    expect(() => parseHashList(`${A.slice(1)}  x`)).toThrow(/line 1/)
    expect(() => parseHashList(`${A}  ../etc/passwd`)).toThrow(/inside the entry/)
    expect(() => parseHashList(`${A}  /etc/passwd`)).toThrow(/inside the entry/)
    expect(() => parseHashList(`${A}  x\n${B}  x`)).toThrow(/twice/)
    expect(() => parseHashList(`${A}x`)).toThrow(/line 1/)
  })

  it('maps keys, folders and node folders', () => {
    expect(keyOf('Fam/hub/models--org--Name-1/snapshots/0123abcd')).toBe(HF_KEY)
    expect(pathOf('Fam__zrresearch-X')).toBe('Fam/zrresearch-X')
    expect(() => pathOf('Fam__..__etc')).toThrow(/Not a library key/)
    expect(() => pathOf('a b')).toThrow(/Not a library key/)
    expect(nodeDirFor(HF_KEY)).toBe('~/.cache/huggingface/hub/models--org--Name-1/snapshots/0123abcd')
    expect(nodeDirFor('GLM__local__apex')).toBe('~/models/library/GLM/local/apex')
  })

  it('parses INDEX.tsv, skipping the header and bad keys', () => {
    const idx = parseIndex(`key\tfiles\tbytes\tmade_at\n${HF_KEY}\t3\t1000\t2026-12-16T10:00:00Z\nFam__plain\t2\t20\t\nbad key\t1\t1\tx\n`)
    expect(idx.map((e) => e.key)).toEqual(['Fam__hub__models--org--Name-1__snapshots__0123abcd', 'Fam__plain'])
    expect(idx[0]).toMatchObject({ kind: 'hf', repo: 'org/Name-1', revision: '0123abcd', files: 3, bytes: 1000 })
    expect(idx[1]).toMatchObject({ kind: 'plain', repo: null, path: 'Fam/plain' })
    // the header names the columns, whatever their order
    const named = parseIndex(`key\tpath\tfiles\tbytes\tmade_at\tsource\nFam__plain\tFam/plain\t4\t99\tt\tblob-names\n`)
    expect(named).toEqual([expect.objectContaining({ key: 'Fam__plain', files: 4, bytes: 99, madeAt: 't' })])
  })

  it('joins the list with library sizes and fails on a listed file that is missing', async () => {
    const run = async (cmd: string) => {
      if (cmd.includes('INDEX.tsv')) return { code: 0, stdout: `${HF_KEY}\t2\t30\tx\n`, stderr: '' }
      if (cmd.startsWith('cat')) return { code: 0, stdout: `${A}  a.json\n${B}  w.safetensors\n`, stderr: '' }
      if (cmd.includes('find -L')) return { code: 0, stdout: '10\ta.json\n20\tw.safetensors\n5\t.copied\n', stderr: '' }
      return { code: 1, stdout: '', stderr: 'no' }
    }
    const lib = new Library(CFG, run)
    expect((await lib.entry(HF_KEY)).files).toBe(2)
    await expect(lib.entry('Fam__nope')).rejects.toThrow(/No library entry/)
    expect(await lib.files(HF_KEY)).toEqual([
      { sha256: A, path: 'a.json', bytes: 10 },
      { sha256: 'b'.repeat(64), path: 'w.safetensors', bytes: 20 },
    ])
    expect(lib.sourceDir(HF_KEY)).toBe('/mnt/lib/Fam/hub/models--org--Name-1/snapshots/0123abcd')
    expect(lib.minFreeGB('n2')).toBe(50)
    expect(lib.minFreeGB('n1')).toBe(200)
    const short = new Library(CFG, async (cmd) => (cmd.includes('find') ? { code: 0, stdout: '10\ta.json\n', stderr: '' } : run(cmd)))
    await expect(short.files(HF_KEY)).rejects.toThrow(/w.safetensors is in the hash list/)
  })
})
