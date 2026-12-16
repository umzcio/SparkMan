// @vitest-environment node
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPlan, candidates, pathNames, folderNames, formatPlan, freedTogether, indexLibrary, matchUnit, namesIn, nodeCallVia, planCleanup, type LauncherRef, type LibraryReader, type NodeCall, type NodeFile } from './cleanup.ts'
import type { LibraryEntry, LibraryFile } from './library.ts'

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const MB = 1024 * 1024

let tmp: string
let home: string
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'sparkman-clean-'))
  home = path.join(tmp, 'home')
  mkdirSync(home)
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

/** the node script, run locally with HOME pointed at the fixture home */
const local: NodeCall = nodeCallVia(
  (_host, command, input, timeoutMs) =>
    new Promise((resolve) => {
      const child = execFile('bash', ['-c', command], { env: { ...process.env, HOME: home }, timeout: timeoutMs, maxBuffer: 64 * MB }, (err, stdout, stderr) =>
        resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0, stdout, stderr }),
      )
      child.stdin?.end(input)
    }),
)

function write(rel: string, data: Buffer | string) {
  const p = path.join(home, rel)
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, data)
  return p
}

const WEIGHTS = Buffer.alloc(2 * MB, 7)
const CONFIG = '{"layers": 2}'

/** a plain model folder identical to the library entry Fam__good */
function goodCopy(rel: string) {
  write(`${rel}/config.json`, CONFIG)
  write(`${rel}/model.safetensors`, WEIGHTS)
}

function library(extra: Record<string, [string, Buffer | string][]> = {}, problems: Record<string, string> = {}): LibraryReader {
  const lists: Record<string, [string, Buffer | string][]> = {
    Fam__good: [['config.json', CONFIG], ['model.safetensors', WEIGHTS], ['README.md', 'library-only file']],
    'Fam__hub__models--org--Name__snapshots__rev1': [['config.json', CONFIG], ['model.safetensors', WEIGHTS]],
    ...extra,
  }
  const files = (key: string): LibraryFile[] => lists[key].map(([p, d]) => ({ path: p, sha256: sha(d), bytes: Buffer.byteLength(d) }))
  return {
    entries: async () => Object.keys(lists).map((key) => ({ key, path: key.split('__').join('/'), files: lists[key].length, bytes: 0, madeAt: '', kind: key.includes('__hub__') ? 'hf' : 'plain', repo: null, revision: null, problem: problems[key] ?? null }) as LibraryEntry),
    files: async (key) => files(key),
  }
}

/** a docker stand-in: `ps -q` lists the containers given, `inspect` reports their mounts */
function fakeDocker(mounts: string[]) {
  const p = path.join(tmp, 'docker')
  const inspect = JSON.stringify([{ Name: '/web', Mounts: mounts.map((m) => ({ Source: m })) }])
  writeFileSync(p, `#!/bin/sh\nif [ "$1" = ps ]; then ${mounts.length ? 'echo abc' : 'true'}; else cat <<'EOF'\n${inspect}\nEOF\nfi\n`)
  chmodSync(p, 0o755)
  return p
}

const launcher = (patch: Partial<LauncherRef>): LauncherRef => ({ id: 'ln-1', name: 'L', nodeIds: ['n1'], dir: '~/recipe', ...patch })

async function plan(launchers: LauncherRef[] = [], opts: { mounts?: string[]; lib?: LibraryReader } = {}) {
  return planCleanup({ node: 'n1', docker: fakeDocker(opts.mounts ?? []) }, { call: local, library: opts.lib ?? library(), launchers })
}

const verdict = (p: Awaited<ReturnType<typeof plan>>, rel: string) => p.folders.find((f) => f.path === path.join(home, rel))

describe('cleanup helpers', () => {
  it('names a folder only as a whole name', () => {
    expect(namesIn('MODEL_DIR=$HOME/models/Bolt-v2', 'Bolt-v2')).toBe(true)
    expect(namesIn('MODEL_DIR="/home/u/models/Bolt-v2/"', 'Bolt-v2')).toBe(true)
    expect(namesIn('MODEL_DIR=$HOME/models/Bolt-v2b', 'Bolt-v2')).toBe(false)
    expect(namesIn('MODEL_DIR=$HOME/models/Bolt-v2-h2', 'Bolt-v2')).toBe(false)
    expect(namesIn('MODEL_DIR=$HOME/models/Bolt-v2.bak', 'Bolt-v2')).toBe(false)
    expect(namesIn('use Bolt-v2.', 'Bolt-v2')).toBe(true)
    // shell defaults: ${X:-name}
    expect(namesIn('DRAFT_ID="${DRAFT_ID:-incoai/Ornith-DFlash2}"', 'incoai/Ornith-DFlash2')).toBe(true)
    expect(namesIn('X=foo-Bolt-v2', 'Bolt-v2')).toBe(false)
    // plain words count only as a path component
    expect(namesIn('this works and is good', 'good')).toBe(false)
    expect(namesIn('MODEL_DIR=$HOME/models/good', 'good')).toBe(true)
    expect(namesIn('MODEL_DIR=$HOME/models/good/', 'good')).toBe(true)
    expect(namesIn('MODEL_ID=org/Name-X', 'org/Name-X')).toBe(true)
    expect(folderNames('/h/.cache/huggingface/hub/models--org--Name-X')).toEqual(['models--org--Name-X', 'org/Name-X'])
  })

  it('reads recipe paths: the folder, inside it, above it (not generic roots), or a prefix built from a variable', () => {
    const h = '/home/u'
    expect(pathNames('$HOME/models/X', '/home/u/models/X', h)).toBe(true)
    expect(pathNames('~/models/X/model.safetensors', '/home/u/models/X', h)).toBe(true)
    expect(pathNames('$HOME/.cache/tf-x', '/home/u/.cache/tf-x/engram-1bae0e10', h)).toBe(true)
    expect(pathNames('$HOME/.cache/tf-x/engram-', '/home/u/.cache/tf-x/engram-1bae0e10', h)).toBe(true)
    expect(pathNames('${HOME}/.cache/huggingface', '/home/u/.cache/huggingface/hub/models--a--b', h)).toBe(false)
    expect(pathNames('/home/u/models', '/home/u/models/X', h)).toBe(false)
    expect(pathNames('$HOME/models/X-', '/home/u/models/X-2', h)).toBe(true)
    expect(pathNames('$HOME/.cache/huggingface/hub/models--', '/home/u/.cache/huggingface/hub/models--a--b', h)).toBe(false)
    expect(pathNames('$HOME/models/Y', '/home/u/models/X', h)).toBe(false)
    expect(pathNames('$HOME/models/X2', '/home/u/models/X', h)).toBe(false)
  })

  it('picks candidates by path and size, then matches only on full hashes', () => {
    const idx = indexLibrary(new Map([['E', [{ path: 'a', sha256: 'x'.repeat(64), bytes: 10 }, { path: 'b', sha256: 'y'.repeat(64), bytes: 90 }]]]))
    const files: NodeFile[] = [['a', 10, '1', '1', 1], ['b', 90, '1', '1', 2]]
    expect(candidates(files, idx)).toEqual(['E'])
    expect(candidates([['c', 100, '1', '1', 3]], idx)).toEqual([])
    expect(matchUnit(files, new Map([['a', 'x'.repeat(64)], ['b', 'y'.repeat(64)]]), ['E'], idx).key).toBe('E')
    const bad = matchUnit(files, new Map([['a', 'x'.repeat(64)], ['b', 'z'.repeat(64)]]), ['E'], idx)
    expect(bad).toMatchObject({ key: null, nearest: 'E', differs: ['b has other content'] })
  })

  it('counts hard links once across a set', () => {
    const a = { freedAlone: 4096, shared: [['1:5', 2, 1000, 1]] as [string, number, number, number][] }
    const b = { freedAlone: 4096, shared: [['1:5', 2, 1000, 1]] as [string, number, number, number][] }
    expect(freedTogether([a])).toBe(4096)
    expect(freedTogether([a, b])).toBe(4096 * 2 + 1000)
  })
})

describe('cleanup on a node (node script run locally)', () => {
  it('removes a verified, unused copy and keeps everything else (negative controls)', async () => {
    goodCopy('models/good')
    // 1. not in the library
    write('models/stranger/model.safetensors', Buffer.alloc(MB, 1))
    // 2. one flipped byte, same size
    goodCopy('models/flipped')
    const w = Buffer.from(WEIGHTS)
    w[12345] ^= 1
    write('models/flipped/model.safetensors', w)
    // 3. named by a launcher's recipe on this node
    goodCopy('models/named')
    write('recipe/start.sh', 'MODEL_DIR=$HOME/models/named\n')
    // 4. pinned
    goodCopy('models/pinned')
    write('models/pinned/.sparkman-keep', '')
    // docs and logs in a recipe folder don't count
    goodCopy('models/Doc-Named-1')
    write('recipe/README.md', 'Tested with $HOME/models/Doc-Named-1\n')
    write('recipe/logs/run.log', 'loading /x/models/Doc-Named-1\n')
    write('recipe/serve.sh', '#!/bin/bash\n# was: MODEL=$HOME/models/Doc-Named-1\n  // or Doc-Named-1\nexec true\n')
    // a launcher on another node naming "good" does not keep it here
    write('other/start.sh', 'MODEL_DIR=$HOME/models/good\n')
    const p = await plan([launcher({}), launcher({ id: 'ln-2', name: 'Elsewhere', nodeIds: ['n2'], dir: '~/other' })])
    expect(verdict(p, 'models/good')).toMatchObject({ removable: true, keys: ['Fam__good'], verified: true })
    expect(verdict(p, 'models/stranger')).toMatchObject({ removable: false, keys: [], reasons: ['not in library'] })
    expect(verdict(p, 'models/flipped')).toMatchObject({ removable: false, verified: false, reasons: ['differs from library'] })
    expect(verdict(p, 'models/flipped')!.units[0].differs).toEqual(['model.safetensors has other content'])
    expect(verdict(p, 'models/named')).toMatchObject({ removable: false, verified: true, reasons: ['named by a launcher'] })
    expect(verdict(p, 'models/named')!.namedBy[0]).toContain('~/recipe/start.sh')
    expect(verdict(p, 'models/pinned')).toMatchObject({ removable: false, verified: true, pinned: true, reasons: ['pinned'] })
    expect(verdict(p, 'models/Doc-Named-1')!.removable).toBe(true)
    expect(p.selected.sort()).toEqual([path.join(home, 'models/Doc-Named-1'), path.join(home, 'models/good')])
    expect(formatPlan(p, 'dry-run')).toContain('REMOVE ' + path.join(home, 'models/good'))

    const res = await applyPlan(p, local, () => {}, fakeDocker([]))
    expect(res.every((r) => r.ok)).toBe(true)
    expect(readdirSync(path.join(home, 'models')).sort()).toEqual(['flipped', 'named', 'pinned', 'stranger'])
  })

  it('never matches a partial library entry', async () => {
    write('models/partial/model-00001-of-00009.safetensors', WEIGHTS)
    const lib = library({ Fam__partial: [['model-00001-of-00009.safetensors', WEIGHTS]] }, { Fam__partial: 'a partial download (2 of 9 shards)' })
    const p = await plan([], { lib })
    expect(verdict(p, 'models/partial')).toMatchObject({ removable: false, keys: [], reasons: ['not in library'] })
    expect(p.notes.join(' ')).toContain('Fam__partial not used for matching: a partial download')
  })

  it('keeps a folder a running container mounts, or one above it', async () => {
    goodCopy('models/good')
    goodCopy('models/good2')
    const p = await plan([], { mounts: [path.join(home, 'models/good'), path.join(tmp, 'unrelated')] })
    expect(verdict(p, 'models/good')).toMatchObject({ removable: false, reasons: ['mounted by a container'] })
    expect(verdict(p, 'models/good2')!.removable).toBe(true)
    const q = await plan([], { mounts: [home] })
    expect(q.folders.every((f) => !f.removable)).toBe(true)
  })

  it('keeps everything when docker cannot be asked', async () => {
    goodCopy('models/good')
    const p = await planCleanup({ node: 'n1', docker: path.join(tmp, 'no-docker') }, { call: local, library: library(), launchers: [] })
    expect(verdict(p, 'models/good')).toMatchObject({ removable: false })
    expect(verdict(p, 'models/good')!.reasons).toContain('docker not checked')
  })

  it('keeps the copy a launcher model field points at, or one holding its recipe; tells SparkMan copies from hand-made', async () => {
    goodCopy('models/good')
    goodCopy('models/good2')
    goodCopy('models/good3')
    write('models/good2/recipe/start.sh', 'exec serve\n')
    write('.cache/sparkman/models.json', JSON.stringify({ version: 1, copies: { [path.join(home, 'models/good3')]: { key: 'Fam__good', files: 2, bytes: 1, verifiedAt: 'x', origin: 'copied' } } }))
    const p = await plan([launcher({ dir: '~/models/good2/recipe' }), launcher({ id: 'ln-3', name: 'M', dir: '~/nowhere-but-here', model: { key: 'Fam__good', dir: '~/models/good' } })])
    expect(verdict(p, 'models/good')!.namedBy).toEqual(['launcher "M": model Fam__good at ~/models/good', 'launcher "M": recipe folder ~/nowhere-but-here missing on n1, can\'t check'])
    expect(verdict(p, 'models/good2')!.namedBy.some((s) => s.includes('recipe folder ~/models/good2/recipe'))).toBe(true)
    // the same entry elsewhere on the node is not the launcher's copy, but a missing recipe folder keeps everything
    expect(verdict(p, 'models/good3')).toMatchObject({ managed: 'copied' })
    expect(verdict(p, 'models/good')!.managed).toBeNull()
    write('nowhere-but-here/start.sh', 'exec serve\n')
    const q = await plan([launcher({ id: 'ln-3', name: 'M', dir: '~/nowhere-but-here', model: { key: 'Fam__good', dir: '~/models/good' } })])
    expect(verdict(q, 'models/good')!.removable).toBe(false)
    expect(verdict(q, 'models/good3')).toMatchObject({ removable: true, managed: 'copied' })
    expect(formatPlan(q, 'dry-run')).toContain('SparkMan copies: 1')
  })

  it('reports what hard-linked folders really free, alone and together', async () => {
    goodCopy('models/a')
    mkdirSync(path.join(home, 'models/b'))
    for (const f of ['config.json', 'model.safetensors']) linkSync(path.join(home, 'models/a', f), path.join(home, 'models/b', f))
    const p = await plan()
    const a = verdict(p, 'models/a')!
    const b = verdict(p, 'models/b')!
    expect(a.removable && b.removable).toBe(true)
    expect(a.freedAlone).toBeLessThan(64 * 1024)
    expect(b.freedAlone).toBeLessThan(64 * 1024)
    expect(p.removableBytes).toBeGreaterThanOrEqual(2 * MB)
    expect(a.apparent).toBe(2 * MB + CONFIG.length)
    // removing one of the pair must not make the other look changed
    const res = await applyPlan(p, local, () => {}, fakeDocker([]))
    expect(res.map((r) => r.ok)).toEqual([true, true])
    expect(existsSync(path.join(home, 'models/a')) || existsSync(path.join(home, 'models/b'))).toBe(false)
  })

  it('handles HF cache folders: every snapshot verified, no orphan blobs', async () => {
    const blob = (repo: string, data: Buffer | string, name = sha(data)) => write(`.cache/huggingface/hub/${repo}/blobs/${name}`, data)
    const link = (repo: string, rev: string, file: string, data: Buffer | string) => {
      blob(repo, data)
      const p = path.join(home, `.cache/huggingface/hub/${repo}/snapshots/${rev}/${file}`)
      mkdirSync(path.dirname(p), { recursive: true })
      symlinkSync(`../../blobs/${sha(data)}`, p)
    }
    for (const repo of ['models--org--Name', 'models--org--Other']) {
      link(repo, 'rev1', 'config.json', CONFIG)
      link(repo, 'rev1', 'model.safetensors', WEIGHTS)
      write(`.cache/huggingface/hub/${repo}/refs/main`, 'rev1')
    }
    blob('models--org--Other', 'half a download', 'abc.incomplete')
    const p = await plan()
    expect(verdict(p, '.cache/huggingface/hub/models--org--Name')).toMatchObject({ removable: true, kind: 'hf', keys: ['Fam__hub__models--org--Name__snapshots__rev1'] })
    expect(verdict(p, '.cache/huggingface/hub/models--org--Name')!.freedAlone).toBeGreaterThan(2 * MB)
    expect(verdict(p, '.cache/huggingface/hub/models--org--Other')).toMatchObject({ removable: false, verified: false })
    expect(verdict(p, '.cache/huggingface/hub/models--org--Other')!.problems[0]).toMatch(/blob/)
  })

  it('finds the folders a launcher points at outside the usual roots, and keeps them', async () => {
    goodCopy('work/out/good-out')
    goodCopy('work/out/default-out')
    write('recipe/config.sh', 'OUT="${OUT:-$HOME/work/out/default-out}"\n')
    write('recipe/start.sh', 'exec serve /dev/null\n')
    write('recipe/env', `WEIGHTS=${path.join(home, 'work/out/good-out')}/model.safetensors\n`)
    const p = await plan([launcher({})])
    expect(verdict(p, 'work/out/good-out')).toMatchObject({ via: 'launcher path', verified: true, removable: false, reasons: ['named by a launcher'] })
    expect(verdict(p, 'work/out/default-out')).toMatchObject({ via: 'launcher path', removable: false, reasons: ['named by a launcher'] })
  })

  it('keeps a folder with a copy in progress', async () => {
    goodCopy('models/good')
    write('models/good/sub.part/x', 'partial')
    goodCopy('models/other.part')
    const p = await plan()
    expect(verdict(p, 'models/good')!.removable).toBe(false)
    expect(verdict(p, 'models/good')!.problems).toEqual(['copy in progress: sub.part'])
    expect(verdict(p, 'models/other.part')).toMatchObject({ removable: false, reasons: ['unverifiable content'], problems: ['copy in progress'] })
  })

  it('keeps a folder a recipe reaches through a variable-built path', async () => {
    goodCopy('.cache/tf-x/engram-1bae0e10')
    write('recipe/config.sh', 'ENGRAM_DIR="${ENGRAM_DIR:-\\$HOME/.cache/tf-x/engram-${REV:0:8}}"\n')
    // not under the default roots, so scan it as a root
    const q = await planCleanup({ node: 'n1', roots: ['~/.cache/tf-x'], docker: fakeDocker([]) }, { call: local, library: library(), launchers: [launcher({})] })
    expect(verdict(q, '.cache/tf-x/engram-1bae0e10')).toMatchObject({ verified: true, removable: false, reasons: ['named by a launcher'] })
  })

  it('follows the paths a launcher script names: called recipes, their env files, HF ids in ${X:-...} defaults', async () => {
    goodCopy('vt/glm-flash-nvfp4')
    goodCopy('vt/unused-copy')
    const blobSha = sha(WEIGHTS)
    write(`.cache/huggingface/hub/models--org--Name/blobs/${blobSha}`, WEIGHTS)
    mkdirSync(path.join(home, '.cache/huggingface/hub/models--org--Name/snapshots/rev1'), { recursive: true })
    symlinkSync(`../../blobs/${blobSha}`, path.join(home, '.cache/huggingface/hub/models--org--Name/snapshots/rev1/model.safetensors'))
    // the launcher folder only calls into recipes elsewhere in the home folder
    write('swap/up-a.sh', 'R=$HOME/glm53/recipe-a\ncd $R && ./scripts/start.sh 0\n')
    write('swap/up-b.sh', 'cd $HOME/glm53/recipe-b || exit 1\nexec ./start-tp3.sh\nKEY=$HOME/.ssh/id_x\n')
    write('.ssh/config', 'Host x\n')
    write('glm53/recipe-a/.env', 'MODEL_HOST_PATH=$HOME/vt/glm-flash-nvfp4\n')
    write('glm53/recipe-a/scripts/start.sh', 'source .env\n')
    write('glm53/recipe-b/scripts/config.sh', 'MODEL_ID="${MODEL_ID:-org/Name}"\n')
    const lib = library({ 'Fam__hub__models--org--Name__snapshots__rev1': [['model.safetensors', WEIGHTS]] })
    const q = await planCleanup({ node: 'n1', roots: ['~/models', '~/.cache/huggingface/hub', '~/vt'], docker: fakeDocker([]) }, { call: local, library: lib, launchers: [launcher({ name: 'GLM ring', dir: '~/swap' })] })
    expect(verdict(q, 'vt/glm-flash-nvfp4')).toMatchObject({ verified: true, removable: false, reasons: ['named by a launcher'] })
    expect(verdict(q, 'vt/glm-flash-nvfp4')!.namedBy.join(' ')).toContain('launcher "GLM ring": path $HOME/vt/glm-flash-nvfp4')
    expect(verdict(q, '.cache/huggingface/hub/models--org--Name')).toMatchObject({ verified: true, removable: false })
    expect(verdict(q, '.cache/huggingface/hub/models--org--Name')!.namedBy.join(' ')).toContain('~/glm53/recipe-b/scripts/config.sh')
    expect(q.recipes[0].followed.sort()).toEqual(['~/glm53/recipe-a', '~/glm53/recipe-b'])
    // negative control: a copy no recipe reaches can still go
    expect(verdict(q, 'vt/unused-copy')!.removable).toBe(true)
  })

  it('counts the file cap per launcher folder, and a search cut short keeps everything', async () => {
    goodCopy('models/one-copy-1')
    for (let i = 0; i < 5; i++) write(`big/f${i}.sh`, 'true\n')
    write('small/start.sh', 'MODEL_DIR=$HOME/models/one-copy-1\n')
    // the big folder alone passes the cap; the small one is still read in full
    const p = await planCleanup({ node: 'n1', maxRecipeFiles: 3, docker: fakeDocker([]) }, { call: local, library: library(), launchers: [launcher({ name: 'Big', dir: '~/big' }), launcher({ id: 'ln-2', name: 'Small', dir: '~/small' })] })
    const v = verdict(p, 'models/one-copy-1')!
    expect(v.namedBy.some((x) => x.startsWith('launcher "Small": ~/small/start.sh'))).toBe(true)
    expect(v.namedBy.some((x) => x.includes('"Big": recipe search of ~/big stopped at the file cap'))).toBe(true)
    expect(v.removable).toBe(false)
  })

  it('labels a folder holding part of an entry as a subset, and never counts it as a SparkMan copy', async () => {
    write('models/part/model.safetensors', WEIGHTS)
    goodCopy('models/whole')
    write('models/whole/README.md', 'library-only file')
    write('.cache/sparkman/models.json', JSON.stringify({ version: 1, copies: { [path.join(home, 'models/part')]: { key: 'Fam__good', files: 1, bytes: 1, verifiedAt: 'x', origin: 'copied' }, [path.join(home, 'models/whole')]: { key: 'Fam__good', files: 3, bytes: 1, verifiedAt: 'x', origin: 'copied' } } }))
    const p = await plan()
    expect(verdict(p, 'models/part')).toMatchObject({ removable: true, subset: true, managed: null, manifestSubset: true })
    // (it matches the 2-file entry best: the one with the fewest files it lacks)
    expect(verdict(p, 'models/part')!.units[0]).toMatchObject({ key: 'Fam__hub__models--org--Name__snapshots__rev1', files: 1, libFiles: 2, subset: true })
    expect(verdict(p, 'models/whole')).toMatchObject({ removable: true, subset: false, managed: 'copied', manifestSubset: false })
    const text = formatPlan(p, 'dry-run')
    expect(text).toContain('subset of Fam__hub__models--org--Name__snapshots__rev1 (1 of 2 files)')
    expect(text).toContain('Fam__good (all 3 files)')
    expect(text).toContain('only a subset: not counted as a SparkMan copy')
  })

  it('archived launchers do not count as users; a live one still protects its folder', async () => {
    goodCopy('models/old-copy-1')
    goodCopy('models/live-copy-1')
    write('old/start.sh', 'MODEL_DIR=$HOME/models/old-copy-1\n')
    write('live/start.sh', 'MODEL_DIR=$HOME/models/live-copy-1\n')
    const p = await plan([launcher({ name: 'Old', dir: '~/old', archived: true }), launcher({ id: 'ln-2', name: 'Live', dir: '~/live' })])
    expect(verdict(p, 'models/old-copy-1')!.removable).toBe(true)
    expect(verdict(p, 'models/live-copy-1')).toMatchObject({ removable: false, reasons: ['named by a launcher'] })
    expect(p.notes.join(' ')).toContain('1 archived launcher(s)')
  })

  it('refuses to delete a folder that changed after the check', async () => {
    goodCopy('models/good')
    const p = await plan()
    write('models/good/config.json', '{"layers": 3}')
    const res = await applyPlan(p, local, () => {}, fakeDocker([]))
    expect(res[0]).toMatchObject({ ok: false, error: 'changed since the check' })
    expect(existsSync(path.join(home, 'models/good/model.safetensors'))).toBe(true)
  })

  it('refuses to delete when a pin appears after the check', async () => {
    goodCopy('models/good')
    const p = await plan()
    write('models/good/.sparkman-keep', '')
    const res = await applyPlan(p, local, () => {}, fakeDocker([]))
    expect(res[0].ok).toBe(false)
    expect(statSync(path.join(home, 'models/good')).isDirectory()).toBe(true)
    expect(readFileSync(path.join(home, 'models/good/config.json'), 'utf8')).toBe(CONFIG)
  })
})
