/**
 * Model cleanup on one node: find the model folders, and remove only copies the library holds byte for byte that
 * nothing uses.
 *
 * A folder is removable only if all of these hold:
 *   - every file in it has a full sha256 (computed on the node) equal to a library entry's hash list
 *     (bookkeeping files are ignored: the pin, `.copied`, `SHA256SUMS*`, `.cache/huggingface/` download metadata);
 *     an HF cache folder (`models--org--name`) needs every snapshot verified and no blob that no snapshot uses;
 *   - no launcher whose nodes include this node names it (archived launchers don't count): its model field, or a
 *     line in its recipe folder on the head, or in the folders that recipe's paths lead to (scripts it calls or
 *     sources, folders it cd's to; two hops), naming the folder's name, HF repo id or a path to it anywhere on the
 *     node (docs, logs, patches and comment lines don't count), or the folder lies inside its recipe folder or holds it;
 *   - no running container mounts it (or a folder above it), and no process this account can see has it open;
 *   - it carries no keep pin (a `.sparkman-keep` file in the folder).
 * Anything that can't be checked (docker not answering, a recipe folder missing on its head, a symlinked folder)
 * keeps the folder.
 *
 * A folder holding only some of an entry's files (each byte-equal) is removable but reported as a subset, and is never
 * counted as a SparkMan copy even when the node manifest lists it.
 *
 * Sizes are unique-inode bytes: `freedAlone` is what removing the folder by itself frees (a file hard-linked from
 * elsewhere frees nothing); the total for a set is computed over the set, so links between its folders count.
 */
import { CLEANUP_NODE_SCRIPT } from './cleanup-node-script.ts'
import { MANIFEST, type ManifestCopy } from './deploy.ts'
import type { LibraryEntry, LibraryFile } from './library.ts'

export const PIN_FILE = '.sparkman-keep'
export const DEFAULT_ROOTS = ['~/models', '~/.cache/huggingface/hub']

/** a file as the node reports it: path relative to its unit, size, mtime ns, ctime ns, inode */
export type NodeFile = [string, number, string, string, number]

export interface ScannedFolder {
  path: string
  via: 'scan' | 'launcher path'
  kind: 'hf' | 'plain'
  symlink: boolean
  pinned: boolean
  problems: string[]
  ownBytes?: number
  freedAlone?: number
  apparent?: number
  /** inodes with more than one link: [dev:ino, links, bytes on disk, links inside this folder] */
  shared?: [string, number, number, number][]
  lastRead?: number
  fingerprint?: string
  snapshots?: { rev: string; files: NodeFile[] }[]
  files?: NodeFile[]
}

export interface ScanResult {
  home: string
  disk: { size: number; free: number }
  /** the node's manifest of SparkMan copies, by absolute path */
  manifest?: Record<string, ManifestCopy>
  folders: ScannedFolder[]
}

/** the subset of a stored launcher this reads */
export interface LauncherRef {
  id: string
  name: string
  nodeIds: string[]
  dir: string
  state?: string
  archived?: boolean
  /** the library model it deploys: { key, dir } */
  model?: { key?: string; dir?: string } | null
}

export interface LibraryReader {
  entries(): Promise<LibraryEntry[]>
  files(key: string): Promise<LibraryFile[]>
}

/** runs a request against the node script on one host */
export type NodeCall = (host: string, req: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>

/** sha256 by absolute path, valid while size, mtime, ctime and inode are unchanged */
export interface HashCache {
  get(node: string, path: string): [string, number, string, string, number] | undefined
  set(node: string, path: string, v: [string, number, string, string, number]): void
  save(): void
}

export interface UnitMatch {
  /** snapshot revision, or null for a plain folder */
  rev: string | null
  files: number
  bytes: number
  /** the entry every file matches */
  key: string | null
  /** closest candidate when nothing matched, and why */
  nearest: string | null
  differs: string[]
  /** files hashed (false: no library entry came close, so nothing was hashed) */
  hashed: boolean
  /** files in the matched entry's list (without bookkeeping the node ignores); null when nothing matched */
  libFiles: number | null
  /** the folder holds only some of the entry's files (each one byte-equal) */
  subset: boolean
}

export interface FolderReport {
  path: string
  kind: 'hf' | 'plain'
  via: string
  apparent: number
  freedAlone: number
  lastRead: number
  units: UnitMatch[]
  /** library keys (one per snapshot for HF folders); empty = not in library */
  keys: string[]
  verified: boolean
  pinned: boolean
  /** in the node's SparkMan manifest: copied by SparkMan, or adopted after a check; null = made by hand (or a subset) */
  managed: 'copied' | 'verified' | null
  /** some unit holds only part of its library entry: still removable when every file matches, but never a node copy */
  subset: boolean
  /** listed in the manifest although it is only a subset of its entry (so not counted as a SparkMan copy) */
  manifestSubset: boolean
  namedBy: string[]
  mountedBy: string[]
  openBy: string[]
  problems: string[]
  removable: boolean
  /** why it stays (empty when removable) */
  reasons: string[]
  fingerprint?: string
  shared: [string, number, number, number][]
}

export interface NodePlan {
  node: string
  home: string
  disk: { size: number; free: number }
  at: number
  folders: FolderReport[]
  /** bytes removing every removable folder would free, links between them counted */
  removableBytes: number
  /** what --free picked (paths), and what that frees */
  selected: string[]
  selectedBytes: number
  floorBytes?: number
  /** per launcher on this node: the folders its recipe's paths led to, read along with its own */
  recipes: { launcher: string; head: string; dir: string; followed: string[] }[]
  notes: string[]
}

export const nodeCallVia = (exec: (host: string, command: string, input: string, timeoutMs: number) => Promise<{ code: number; stdout: string; stderr: string }>): NodeCall =>
  async (host, req, timeoutMs = 120_000) => {
    const r = await exec(host, `python3 -c ${shq(CLEANUP_NODE_SCRIPT)}`, JSON.stringify(req), timeoutMs)
    if (r.code !== 0) throw new Error(`${host}: node script ${String(req.cmd)} failed (exit ${r.code}): ${r.stderr.trim().slice(-300)}`)
    return JSON.parse(r.stdout)
  }

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Does `line` name `name`? Only as a whole name (not part of a longer one). A plain word ("good", "hf") counts
 * only as a path component (after a "/"), so prose in a recipe's docs doesn't pin a folder; a name with a digit or
 * one of "-_." (most model folders) or an org/name repo id counts anywhere.
 */
export function namesIn(line: string, name: string): boolean {
  const plain = /^[A-Za-z]+$/.test(name)
  // a "-" counts as part of a longer name only after a name character (so shell's ${X:-name} still names it)
  const before = plain ? '(?<=/)' : '(?<![A-Za-z0-9_.+])(?<![A-Za-z0-9_.+]-)'
  return new RegExp(`${before}${esc(name)}(?![A-Za-z0-9_+-]|\\.[A-Za-z0-9])`).test(line)
}

const shellHome = (p: string, home: string) => p.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, home)

/**
 * Does a path a recipe mentions point at `folder`? Yes when it is the folder, lies inside it, holds it (unless it
 * is a generic root like the home folder or the HF cache), or is a name prefix built from a variable
 * (`$HOME/.cache/x/engram-${REV:0:8}` is seen as `$HOME/.cache/x/engram-`).
 */
export function pathNames(token: string, folder: string, home: string): boolean {
  const t = shellHome(token, home).replace(/\/+$/, '')
  if (!t.startsWith('/')) return false
  if (inside(t, folder)) return true
  const generic = new Set(['', '/home', '/tmp', '/var', '/var/tmp', '/srv', '/mnt', '/data', home, `${home}/models`, `${home}/.cache`, `${home}/.cache/huggingface`, `${home}/.cache/huggingface/hub`])
  if (generic.has(t)) return false
  if (inside(folder, t)) return true
  // a partial last component: the recipe completes it from a variable
  const cut = t.lastIndexOf('/')
  const partial = t.slice(cut + 1)
  return cut > 0 && /[-_.]$/.test(t) && partial.length >= 2 && !/^models-+$/.test(partial) && folder.startsWith(t)
}

/** the names a recipe would use for a folder: its own name and, for an HF cache folder, its repo id */
export function folderNames(path: string): string[] {
  const base = path.split('/').filter(Boolean).pop() ?? path
  const out = [base]
  const m = /^models--([^/]+?)--(.+)$/.exec(base)
  if (m) out.push(`${m[1]}/${m[2]}`)
  return out
}

export const expandHome = (p: string, home: string) => (p === '~' ? home : p.startsWith('~/') ? `${home}/${p.slice(2)}` : p)
const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.replace(/\/+$/, '') + '/')

/** files the node side skips as bookkeeping (the node script's `bookkeeping`): lists, `.copied`, HF download metadata */
export const nodeIgnores = (p: string) => p === PIN_FILE || p === '.copied' || (p.split('/').pop() ?? '').startsWith('SHA256SUMS') || p.startsWith('.cache/huggingface/')

/** units of a folder: one per HF snapshot, or the folder itself */
export function unitsOf(f: ScannedFolder): { rev: string | null; base: string; files: NodeFile[]; hint: string }[] {
  const name = f.path.split('/').filter(Boolean).pop() ?? ''
  if (f.kind === 'hf') return (f.snapshots ?? []).map((s) => ({ rev: s.rev, base: `${f.path}/snapshots/${s.rev}`, files: s.files, hint: `__${name}__snapshots__${s.rev}` }))
  return [{ rev: null, base: f.path, files: f.files ?? [], hint: `__${name}` }]
}

export interface LibIndex {
  /** key -> path -> {sha256, bytes} */
  lists: Map<string, Map<string, { sha256: string; bytes: number }>>
  /** "path\0bytes" -> keys holding that file at that size */
  bySize: Map<string, string[]>
}

export function indexLibrary(lists: Map<string, LibraryFile[]>): LibIndex {
  const idx: LibIndex = { lists: new Map(), bySize: new Map() }
  for (const [key, files] of lists) {
    const m = new Map<string, { sha256: string; bytes: number }>()
    for (const f of files) {
      m.set(f.path, { sha256: f.sha256, bytes: f.bytes })
      const k = `${f.path}\0${f.bytes}`
      const arr = idx.bySize.get(k) ?? []
      arr.push(key)
      idx.bySize.set(k, arr)
    }
    idx.lists.set(key, m)
  }
  return idx
}

/** library entries worth hashing a unit for: at least half of its bytes sit in files with the same path and size */
export function candidates(files: NodeFile[], idx: LibIndex): string[] {
  const total = files.reduce((a, f) => a + f[1], 0)
  const hit = new Map<string, number>()
  for (const f of files) for (const k of idx.bySize.get(`${f[0]}\0${f[1]}`) ?? []) hit.set(k, (hit.get(k) ?? 0) + f[1])
  return [...hit].filter(([, b]) => files.length > 0 && b * 2 >= total).sort((a, b) => b[1] - a[1]).map(([k]) => k)
}

/**
 * Match one unit's hashed files against candidate lists. A match needs every node file listed with the same sha256;
 * library files the node lacks are fine (the node copy is a subset of the library's).
 */
export function matchUnit(files: NodeFile[], hashes: Map<string, string>, cands: string[], idx: LibIndex, hint?: string): { key: string | null; nearest: string | null; differs: string[] } {
  let best: { key: string; bad: string[]; good: number } | null = null
  const full: { key: string; score: number }[] = []
  for (const key of cands) {
    const list = idx.lists.get(key)!
    const bad: string[] = []
    let good = 0
    for (const f of files) {
      const want = list.get(f[0])
      const got = hashes.get(f[0])
      if (!want) bad.push(`${f[0]} not in the library's list`)
      else if (!got) bad.push(`${f[0]} not hashed`)
      else if (got !== want.sha256) bad.push(`${f[0]} has other content`)
      else good += f[1]
    }
    // among full matches prefer the entry the folder is named after, then the one with fewest files the node lacks
    if (!bad.length) full.push({ key, score: (hint && key.endsWith(hint) ? 0 : 1e9) + (list.size - files.length) })
    else if (!best || good > best.good) best = { key, bad, good }
  }
  if (full.length) return { key: full.sort((a, b) => a.score - b.score || a.key.localeCompare(b.key))[0].key, nearest: null, differs: [] }
  return { key: null, nearest: best?.key ?? null, differs: best?.bad ?? [] }
}

/** bytes freed by removing all of `folders` together: hard links between them count once */
export function freedTogether(folders: Pick<FolderReport, 'freedAlone' | 'shared'>[]): number {
  let bytes = 0
  const agg = new Map<string, { links: number; size: number; inside: number }>()
  for (const f of folders) {
    // freedAlone already holds inodes whose every link is inside the folder; add the rest only when the set covers them
    bytes += f.freedAlone
    for (const [ino, links, size, count] of f.shared) {
      if (count >= links) continue
      const a = agg.get(ino) ?? { links, size, inside: 0 }
      a.inside += count
      agg.set(ino, a)
    }
  }
  for (const a of agg.values()) if (a.inside >= a.links) bytes += a.size
  return bytes
}

export interface PlanOptions {
  node: string
  roots?: string[]
  scanHome?: boolean
  /** use cached hashes whose stat keys still match (dry runs); --apply always re-hashes */
  useCache?: boolean
  /** stop selecting once this many bytes would be freed (oldest-read first); undefined = all removable */
  freeBytes?: number
  pin?: string
  /** docker command on the node (tests pass a stand-in) */
  docker?: string
  /** only consider folders inside this folder (e.g. one cache root, or a test folder) */
  within?: string
  /** most text files read per launcher folder and the folders it leads to (default 40000) */
  maxRecipeFiles?: number
  /** the free-space floor copies keep on this node (bytes), for the report */
  floorBytes?: number
  log?: (s: string) => void
}

export interface PlanDeps {
  call: NodeCall
  library: LibraryReader
  launchers: LauncherRef[]
  cache?: HashCache
  now?: () => number
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const j = i++
      out[j] = await fn(items[j])
    }
  }))
  return out
}

const GB = 1e9
export const gb = (b: number) => `${(b / GB).toFixed(1)} GB`

export async function planCleanup(opts: PlanOptions, deps: PlanDeps): Promise<NodePlan> {
  const log = opts.log ?? (() => {})
  const now = deps.now ?? Date.now
  const pin = opts.pin ?? PIN_FILE
  const notes: string[] = []
  // archived launchers don't count as users: archiving one lets its copies go
  const onNode = deps.launchers.filter((l) => l.nodeIds.includes(opts.node))
  const mine = onNode.filter((l) => !l.archived)
  if (onNode.length > mine.length) notes.push(`${onNode.length - mine.length} archived launcher(s) on this node not counted as users`)
  const heads = new Map<string, LauncherRef[]>()
  for (const l of mine) heads.set(l.nodeIds[0], [...(heads.get(l.nodeIds[0]) ?? []), l])

  // 1. paths the launchers' recipes name, so their folders are scanned even outside the usual roots
  log(`launchers with ${opts.node}: ${mine.length} (recipes on ${[...heads.keys()].join(', ') || 'no head'})`)
  const tokens = new Set<string>()
  /** "head:dir" -> path-like strings in that recipe folder */
  const recipePaths = new Map<string, string[]>()
  /** "head:dir" -> folders the recipe's paths led to (read too) */
  const followed = new Map<string, string[]>()
  const missingRecipe = new Set<string>()
  /** recipe searches that hit the file cap: their launchers keep every folder (nothing can be ruled out) */
  const truncatedRecipe = new Set<string>()
  for (const [head, ls] of heads) {
    const r = (await deps.call(head, { cmd: 'grep', dirs: [...new Set(ls.map((l) => l.dir))], patterns: [], tokens: true, maxFiles: opts.maxRecipeFiles }, 300_000)) as { hits: { dir: string; missing?: boolean }[]; tokens: Record<string, string[]>; followed?: Record<string, string[]> }
    for (const [dir, fs] of Object.entries(r.followed ?? {})) followed.set(`${head}:${dir}`, fs)
    for (const dir of (r as { truncated?: string[] }).truncated ?? []) truncatedRecipe.add(`${head}:${dir}`)
    for (const h of r.hits) if (h.missing) missingRecipe.add(`${head}:${h.dir}`)
    for (const [dir, ts] of Object.entries(r.tokens)) {
      recipePaths.set(`${head}:${dir}`, ts)
      for (const t of ts) tokens.add(t)
    }
  }

  // 2. the node's model folders
  log(`scanning ${opts.node}`)
  const scan = (await deps.call(opts.node, { cmd: 'scan', roots: [...(opts.roots ?? DEFAULT_ROOTS), ...(opts.within ? [opts.within] : [])], scanHome: !!opts.scanHome, paths: [...tokens], pin, manifest: MANIFEST }, 900_000)) as ScanResult
  if (opts.within) {
    const w = expandHome(opts.within, scan.home)
    scan.folders = scan.folders.filter((f) => inside(f.path, w))
  }
  log(`${scan.folders.length} model folders`)

  // 3. the library's lists
  // every list must load: a report missing an entry would call its copies "not in library"
  const retry = async <T>(what: () => Promise<T>): Promise<T> => {
    for (let i = 0; ; i++) {
      try {
        return await what()
      } catch (err) {
        if (i >= 4) throw err
        await new Promise((r) => setTimeout(r, 2000 * (i + 1)))
      }
    }
  }
  // a partial download's list is never a match: its copies count as "not in library"
  const all = await retry(() => deps.library.entries())
  const entries = all.filter((e) => !e.problem)
  for (const e of all) if (e.problem) notes.push(`library entry ${e.key} not used for matching: ${e.problem}`)
  const lists = new Map<string, LibraryFile[]>()
  await pool(entries, 3, async (e) => {
    lists.set(e.key, await retry(() => deps.library.files(e.key)))
  })
  const idx = indexLibrary(lists)
  log(`library: ${entries.length} entries with lists`)

  // 4. full sha256 of every unit that some entry comes close to
  const unitHashes = new Map<string, Map<string, string>>()
  for (const f of scan.folders) {
    if (f.symlink) continue
    const todo: string[] = []
    for (const u of unitsOf(f)) {
      if (!candidates(u.files, idx).length) continue
      const hm = new Map<string, string>()
      unitHashes.set(u.base, hm)
      for (const nf of u.files) {
        const abs = `${u.base}/${nf[0]}`
        const c = opts.useCache ? deps.cache?.get(opts.node, abs) : undefined
        if (c && c[1] === nf[1] && c[2] === nf[2] && c[3] === nf[3] && c[4] === nf[4]) hm.set(nf[0], c[0])
        else todo.push(abs)
      }
    }
    if (!todo.length) continue
    log(`hashing ${todo.length} files in ${f.path}`)
    const t0 = now()
    const r = (await deps.call(opts.node, { cmd: 'hash', files: todo, parallel: 8 }, 6 * 3600_000)) as { hashes: Record<string, [string, number, string, string, number]>; errors: string[] }
    if (r.errors.length) notes.push(`hash errors in ${f.path}: ${r.errors.join(' ').slice(0, 300)}`)
    let hashedBytes = 0
    for (const [abs, v] of Object.entries(r.hashes)) {
      deps.cache?.set(opts.node, abs, v)
      hashedBytes += v[1]
      for (const u of unitsOf(f)) if (abs.startsWith(u.base + '/')) unitHashes.get(u.base)?.set(abs.slice(u.base.length + 1), v[0])
    }
    const s = (now() - t0) / 1000
    log(`  ${gb(hashedBytes)} in ${s.toFixed(0)} s (${(hashedBytes / 1e6 / Math.max(s, 1)).toFixed(0)} MB/s)`)
    deps.cache?.save()
  }

  // 5. what uses the folders
  const use = (await deps.call(opts.node, { cmd: 'inuse', folders: scan.folders.map((f) => f.path), docker: opts.docker }, 120_000)) as { mounts: { container: string; source: string }[]; dockerError: string | null; procs: Record<string, string[]> }
  if (use.dockerError) notes.push(`docker could not be checked (${use.dockerError}): every folder is kept`)
  const names = new Map<string, string[]>()
  for (const f of scan.folders) names.set(f.path, folderNames(f.path))
  const patterns = [...new Set([...names.values()].flat())]
  const hits: { head: string; dir: string; file: string; pattern: string; line: string }[] = []
  for (const [head, ls] of heads) {
    const r = (await deps.call(head, { cmd: 'grep', dirs: [...new Set(ls.map((l) => l.dir))], patterns, tokens: false, maxFiles: opts.maxRecipeFiles }, 300_000)) as { hits: { dir: string; file?: string; pattern?: string; line?: string; missing?: boolean }[] }
    for (const h of r.hits) if (!h.missing) hits.push({ head, dir: h.dir, file: h.file!, pattern: h.pattern!, line: h.line! })
  }

  // 6. verdicts
  const reports: FolderReport[] = scan.folders.map((f) => {
    const units: UnitMatch[] = unitsOf(f).map((u) => {
      const cands = candidates(u.files, idx)
      const hm = unitHashes.get(u.base)
      const m = cands.length && hm ? matchUnit(u.files, hm, cands, idx, u.hint) : { key: null, nearest: null, differs: [] }
      const libFiles = m.key ? [...idx.lists.get(m.key)!.keys()].filter((p) => !nodeIgnores(p)).length : null
      return { rev: u.rev, files: u.files.length, bytes: u.files.reduce((a, x) => a + x[1], 0), key: m.key, nearest: m.nearest, differs: m.differs, hashed: !!(cands.length && hm), libFiles, subset: libFiles !== null && u.files.length < libFiles }
    })
    const keys = units.map((u) => u.key).filter((k): k is string => !!k)
    const verified = !f.symlink && units.length > 0 && units.every((u) => u.key) && f.problems.length === 0
    const own = names.get(f.path)!
    const namedBy = new Set<string>()
    for (const l of mine) {
      const label = `launcher "${l.name}"${l.archived ? ' (archived)' : ''}`
      // a launcher's model is the copy at model.dir on each of its nodes; with no dir, any copy of its key
      if (l.model?.dir) {
        const md = expandHome(l.model.dir, scan.home)
        if (inside(md, f.path) || inside(f.path, md)) namedBy.add(`${label}: model ${l.model.key ?? ''} at ${l.model.dir}`)
      } else if (l.model?.key && keys.includes(l.model.key)) namedBy.add(`${label}: model ${l.model.key}`)
      const dir = expandHome(l.dir, scan.home)
      if (inside(dir, f.path) || inside(f.path, dir)) namedBy.add(`${label}: recipe folder ${l.dir}`)
      for (const h of hits) {
        if (h.head !== l.nodeIds[0] || h.dir !== l.dir || !own.includes(h.pattern) || !namesIn(h.line, h.pattern)) continue
        namedBy.add(`${label}: ${/^[~/]/.test(h.file) ? h.file : `${l.dir}/${h.file}`}`)
      }
      for (const t of recipePaths.get(`${l.nodeIds[0]}:${l.dir}`) ?? []) {
        if (pathNames(t, f.path, scan.home)) namedBy.add(`${label}: path ${t}`)
      }
      if (missingRecipe.has(`${l.nodeIds[0]}:${l.dir}`)) namedBy.add(`${label}: recipe folder ${l.dir} missing on ${l.nodeIds[0]}, can't check`)
      if (truncatedRecipe.has(`${l.nodeIds[0]}:${l.dir}`)) namedBy.add(`${label}: recipe search of ${l.dir} stopped at the file cap, can't check`)
    }
    const mountedBy = use.mounts.filter((m) => inside(f.path, m.source) || inside(m.source, f.path)).map((m) => `${m.container} (${m.source})`)
    const openBy = use.procs[f.path] ?? []
    const copies = Object.entries(scan.manifest ?? {}).filter(([p]) => inside(p, f.path)).map(([, c]) => c)
    const subset = units.some((u) => u.subset)
    // a subset is never a node copy, even if a manifest lists it
    const managed = copies.length && !subset ? (copies.some((c) => c.origin === 'copied') ? 'copied' : 'verified') : null
    const reasons: string[] = []
    if (f.symlink) reasons.push('symlink')
    if (!units.some((u) => u.key) && !units.some((u) => u.nearest)) reasons.push('not in library')
    else if (!units.every((u) => u.key)) reasons.push('differs from library')
    if (f.problems.length) reasons.push('unverifiable content')
    if (f.pinned) reasons.push('pinned')
    if (namedBy.size) reasons.push('named by a launcher')
    if (mountedBy.length) reasons.push('mounted by a container')
    if (openBy.length) reasons.push('open in a process')
    if (use.dockerError) reasons.push('docker not checked')
    return {
      path: f.path, kind: f.kind, via: f.via, apparent: f.apparent ?? 0, freedAlone: f.freedAlone ?? 0, lastRead: f.lastRead ?? 0,
      units, keys, verified, pinned: f.pinned, managed, subset, manifestSubset: copies.length > 0 && subset, namedBy: [...namedBy], mountedBy, openBy, problems: f.problems,
      removable: verified && reasons.length === 0, reasons, fingerprint: f.fingerprint, shared: f.shared ?? [],
    }
  })

  const removable = reports.filter((r) => r.removable)
  const removableBytes = freedTogether(removable)
  let selected = removable
  if (opts.freeBytes !== undefined) {
    selected = []
    for (const r of [...removable].sort((a, b) => a.lastRead - b.lastRead)) {
      if (freedTogether(selected) >= opts.freeBytes) break
      selected.push(r)
    }
  }
  for (const m of truncatedRecipe) notes.push(`recipe search stopped at the file cap: ${m} (its launcher keeps every folder on this node)`)
  for (const m of missingRecipe) notes.push(`recipe folder missing on its head: ${m} (its launcher keeps every folder on this node it might name)`)
  return { node: opts.node, home: scan.home, disk: scan.disk, at: now(), folders: reports, removableBytes, selected: selected.map((r) => r.path), selectedBytes: freedTogether(selected), floorBytes: opts.floorBytes, recipes: mine.map((l) => ({ launcher: l.name, head: l.nodeIds[0], dir: l.dir, followed: followed.get(`${l.nodeIds[0]}:${l.dir}`) ?? [] })), notes }
}

const when = (ms: number) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '-')

/** the dry-run report */
export function formatPlan(p: NodePlan, mode: 'dry-run' | 'apply'): string {
  const L: string[] = []
  L.push(`models:clean ${mode} for ${p.node}, ${new Date(p.at).toISOString()}`)
  L.push(`disk ${gb(p.disk.size)}, free ${gb(p.disk.free)}. Sizes are unique-inode bytes (GB = 10^9); "frees" = what removing the folder alone frees (hard links elsewhere free nothing).`)
  L.push('Removable = full sha256 of every file equals a library hash list, no launcher on this node names it, no container mounts it, not pinned.')
  L.push('"last read" = newest access time of the folder\'s files; hashing for this report reads them too, so it can show the report\'s own time.')
  L.push('')
  const sorted = [...p.folders].sort((a, b) => Number(b.removable) - Number(a.removable) || b.apparent - a.apparent)
  for (const f of sorted) {
    const lib = f.keys.length
      ? f.units.filter((u) => u.key).map((u) => (u.subset ? `subset of ${u.key} (${u.files} of ${u.libFiles} files)` : `${u.key} (all ${u.files} files)`)).join(', ')
      : f.units.some((u) => u.nearest) ? `not in library (nearest ${[...new Set(f.units.map((u) => u.nearest).filter(Boolean))].join(', ')})` : 'not in library'
    const used = [...f.namedBy, ...f.mountedBy, ...f.openBy]
    L.push(`${f.removable ? 'REMOVE' : 'KEEP  '} ${f.path}`)
    L.push(`       size ${gb(f.apparent)}, frees ${gb(f.freedAlone)}, last read ${when(f.lastRead * 1000)}, found by ${f.via}`)
    L.push(`       library: ${lib}${f.verified ? (f.subset ? ', every file sha256-equal' : ', full sha256 match') : ''}; ${f.managed ? `SparkMan copy (${f.managed})` : f.manifestSubset ? 'in the SparkMan manifest but only a subset: not counted as a SparkMan copy' : 'made by hand (not in the SparkMan manifest)'}`)
    for (const u of f.units) {
      if (u.key || !u.nearest) continue
      L.push(`       ${u.rev ? `snapshot ${u.rev.slice(0, 12)}: ` : ''}differs: ${u.differs.slice(0, 4).join('; ')}${u.differs.length > 4 ? `; +${u.differs.length - 4} more` : ''}`)
    }
    L.push(`       in use: ${used.length ? used.slice(0, 6).join('; ') + (used.length > 6 ? `; +${used.length - 6} more` : '') : 'no'}${f.pinned ? '; pinned' : ''}`)
    if (f.problems.length) L.push(`       problems: ${f.problems.slice(0, 3).join('; ')}`)
    L.push(`       verdict: ${f.removable ? 'remove' : `keep (${f.reasons.join(', ')})`}`)
  }
  L.push('')
  const keep = p.folders.filter((f) => !f.removable)
  const byReason = new Map<string, { n: number; bytes: number }>()
  for (const f of keep) {
    const r = f.reasons[0] ?? 'kept'
    const a = byReason.get(r) ?? { n: 0, bytes: 0 }
    a.n++
    a.bytes += f.freedAlone
    byReason.set(r, a)
  }
  const rem = p.folders.filter((f) => f.removable)
  L.push(`TOTAL removable: ${rem.length} folders, frees ${gb(p.removableBytes)} together (${p.removableBytes} bytes); free after: ${gb(p.disk.free + p.removableBytes)}`)
  if (p.floorBytes !== undefined) {
    const after = p.disk.free + p.removableBytes
    L.push(`  free-space floor for copies on this node: ${gb(p.floorBytes)}; free now ${gb(p.disk.free)} (${p.disk.free >= p.floorBytes ? 'above' : 'below'}), after removing all ${gb(after)} (${after >= p.floorBytes ? 'above' : 'below'}; room for copies: ${gb(Math.max(0, after - p.floorBytes))})`)
  }
  const handMade = rem.filter((f) => !f.managed)
  L.push(`  of these, SparkMan copies: ${rem.length - handMade.length} (${gb(freedTogether(rem.filter((f) => f.managed)))}); made by hand: ${handMade.length} (${gb(freedTogether(handMade))}) - automatic eviction would touch only SparkMan copies`)
  if (p.selected.length !== rem.length) L.push(`--free picked ${p.selected.length} folders (oldest read first), frees ${gb(p.selectedBytes)}`)
  L.push(`TOTAL kept: ${keep.length} folders, ${gb(keep.reduce((a, f) => a + f.freedAlone, 0))} (sum of each folder's own bytes)`)
  for (const [r, a] of [...byReason].sort((x, y) => y[1].bytes - x[1].bytes)) L.push(`  first reason "${r}": ${a.n} folders, ${gb(a.bytes)}`)
  const verifiedKept = keep.filter((f) => f.verified)
  if (verifiedKept.length) L.push(`  of the kept, library-verified but in use or pinned: ${verifiedKept.length} folders, ${gb(verifiedKept.reduce((a, f) => a + f.freedAlone, 0))}`)
  for (const n of p.notes) L.push(`note: ${n}`)
  return L.join('\n') + '\n'
}

export interface ApplyResult {
  path: string
  ok: boolean
  error?: string
  freed?: number
}

/** remove the selected folders of a plan made with useCache false, re-checking mounts and the fingerprint first */
export async function applyPlan(p: NodePlan, call: NodeCall, log: (s: string) => void = () => {}, docker?: string): Promise<ApplyResult[]> {
  const out: ApplyResult[] = []
  for (const path of p.selected) {
    const f = p.folders.find((x) => x.path === path)!
    if (!f.removable || !f.fingerprint) {
      out.push({ path, ok: false, error: 'not removable' })
      continue
    }
    const use = (await call(p.node, { cmd: 'inuse', folders: [path], docker })) as { mounts: { source: string }[]; dockerError: string | null; procs: Record<string, string[]> }
    if (use.dockerError || use.mounts.some((m) => inside(path, m.source) || inside(m.source, path)) || use.procs[path]?.length) {
      out.push({ path, ok: false, error: 'in use now' })
      continue
    }
    const r = (await call(p.node, { cmd: 'delete', path, fingerprint: f.fingerprint, pin: PIN_FILE }, 3600_000)) as { ok: boolean; error?: string; freeBefore?: number; freeAfter?: number }
    const res: ApplyResult = r.ok ? { path, ok: true, freed: r.freeAfter! - r.freeBefore! } : { path, ok: false, error: r.error }
    log(res.ok ? `removed ${path}: df shows ${gb(res.freed!)} more free (planned ${gb(f.freedAlone)})` : `kept ${path}: ${res.error}`)
    out.push(res)
  }
  return out
}
