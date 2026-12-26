// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { indexProblem, keyOf, Library, missingShards, nodeDirFor, parseHashList, parseIndex, partialRows, pathOf, type LibraryConfig } from './library.ts'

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
      if (cmd.includes('INDEX.tsv')) return { code: 0, stdout: `${HF_KEY}\t2\t30\tx\n@@sparkman-library@@ md\n@@sparkman-library@@ list ${HF_KEY}.sha256\n${A}  a.json\n${B}  w.safetensors\n`, stderr: '' }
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

  it('marks partial downloads so they are never served (negative control)', async () => {
    expect(missingShards(['config.json', 'model-00001-of-00024.safetensors', 'model.safetensors.index.json'])).toBe('has 1 of 24 shards (model-*.safetensors)')
    expect(missingShards(['model-00001-of-00002.safetensors', 'model-00002-of-00002.safetensors', 'mtp.safetensors'])).toBeNull()
    // the safetensors index decides when shard names mislead (62 numbered "of-00063" + one named file)
    const idx = JSON.stringify({ weight_map: { a: 'model-00001-of-00003.safetensors', b: 'model-00002-of-00003.safetensors', c: 'model-summary.safetensors' } })
    expect(indexProblem(idx, ['model-00001-of-00003.safetensors', 'model-00002-of-00003.safetensors', 'model-summary.safetensors'])).toBeNull()
    expect(indexProblem(idx, ['model-00001-of-00003.safetensors'])).toBe('a partial download: its list lacks 2 of the 3 files its safetensors index maps')
    expect(indexProblem('not json', [])).toBeUndefined()
    const md = [
      '| Family | Model | Size | Source | Copied |',
      '| Org | models--org--Big (partial) | 15G | PARTIAL, not a usable model: shard 1 of 24 only @fec223cb | 2026-11-15 |',
      '| Org | plain-partial | 1G | PARTIAL download | x |',
      '| Org | models--org--Fine | 1G | all good @abc12345 | x |',
    ].join('\n')
    expect(partialRows(md)).toEqual([{ repoDir: 'models--org--Big', rev: 'fec223cb', path: null }, { repoDir: null, rev: null, path: 'Org/plain-partial' }])
    const big = 'Org__hub__models--org--Big__snapshots__fec223cb020dabff'
    const shards = 'Org__hub__models--org--Sharded__snapshots__aaaa'
    const run = async (cmd: string) => ({
      code: 0,
      stderr: '',
      stdout: cmd.includes('INDEX.tsv')
        ? `key\tpath\tfiles\tbytes\tmade_at\tsource\n${big}\tx\t3\t9\tt\tb\n${shards}\tx\t1\t9\tt\tb\nOrg__plain-partial\tx\t1\t1\tt\tb\nOrg__ok\tx\t1\t1\tt\tb\nOrg__nolist\tx\t1\t1\tt\tb\n@@sparkman-library@@ md\n${md}\n` +
          `@@sparkman-library@@ list ${big}.sha256\nconfig.json\n@@sparkman-library@@ list ${shards}.sha256\nmodel-00001-of-00002.safetensors\n@@sparkman-library@@ list Org__plain-partial.sha256\nw.bin\n@@sparkman-library@@ list Org__ok.sha256\nw.bin\n`
        : '',
    })
    const lib = new Library(CFG, run)
    const byKey = Object.fromEntries((await lib.entries()).map((e) => [e.key, e.problem]))
    expect(byKey).toEqual({
      [big]: 'a partial download (INDEX.md says PARTIAL)',
      [shards]: 'a partial download: its list has 1 of 2 shards (model-*.safetensors)',
      'Org__plain-partial': 'a partial download (INDEX.md says PARTIAL)',
      Org__ok: null,
      Org__nolist: 'no hash list file',
    })
    await expect(lib.entry(big)).rejects.toThrow(/partial download/)
    expect((await lib.entry('Org__ok')).key).toBe('Org__ok')
  })

  it('reads an index beside huge lists: only the names of weights come over', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sparkman-library-'))
    try {
      const sums = path.join(root, 'sums')
      mkdirSync(sums)
      const row = (key: string) => `${key}\tx\t1\t1\tt\tb`
      writeFileSync(path.join(sums, 'INDEX.tsv'), ['key\tpath\tfiles\tbytes\tmade_at\tsource', row('Org__whole'), row('Org__short'), row('Org__work'), ''].join('\n'))
      writeFileSync(path.join(sums, 'Org__whole.sha256'), `${A}  config.json\n${A}  ./model-00001-of-00002.safetensors\n${A} *model-00002-of-00002.safetensors\n`)
      writeFileSync(path.join(sums, 'Org__short.sha256'), `${A}  model-00001-of-00002.safetensors\n`)
      writeFileSync(path.join(sums, 'Org__work.sha256'), Array.from({ length: 20_000 }, (_, i) => `${A}  part/${i}.json\n`).join(''))
      let most = 0
      const lib = new Library({ ...CFG, root, sumsDir: sums }, async (cmd) => {
        const stdout = execFileSync('sh', ['-c', cmd], { encoding: 'utf8' })
        most = Math.max(most, stdout.length)
        return { code: 0, stdout, stderr: '' }
      })
      expect(Object.fromEntries((await lib.entries()).map((e) => [e.key, e.problem]))).toEqual({
        Org__whole: null,
        Org__short: 'a partial download: its list has 1 of 2 shards (model-*.safetensors)',
        Org__work: null,
      })
      expect(most).toBeLessThan(1000)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
