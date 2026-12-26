/**
 * The models library: read-only access to a shared store of model folders and their sha256 lists.
 *
 * API (for the deploy step and the cleanup command):
 *   libraryConfig(file?)            -> LibraryConfig | null    the `library` block of the site config (null = no library)
 *   new Library(cfg, run?)          one reader; `run(cmd)` runs a shell command on the library host (default: ssh)
 *   lib.entries()                   -> LibraryEntry[]          every entry in <sums>/INDEX.tsv; `problem` is set (and the
 *                                                              entry must not be served) for partial downloads: INDEX.md
 *                                                              row says PARTIAL, or N-of-M shards missing from its list
 *   lib.entry(key)                  -> LibraryEntry            one usable entry by key; throws for unknown or partial ones
 *   lib.hashList(key)               -> HashLine[]              its list, parsed from <sums>/<key>.sha256
 *   lib.files(key)                  -> LibraryFile[]           the list joined with each file's size in the library
 *   lib.sourceDir(key)              -> string                  the entry on the SparkMan host's read-only mount
 *   lib.minFreeGB(nodeId)           -> number                  GB a copy must leave free on that node (default 200)
 *   nodeDirFor(key)                 -> string                  default folder for the entry on a node (~/...)
 *   keyOf(path) / pathOf(key)       entry folder (relative to the library root) <-> key
 *   parseHashList(text) / parseIndex(text)   pure parsers (unit-tested)
 *
 * Formats (fixed for every tool that reads or writes them):
 *   key        the entry folder's path relative to the library root, with "/" replaced by "__". For Hugging Face
 *              cache entries the folder is the snapshot: <Family>/hub/models--<org>--<name>/snapshots/<rev>.
 *   <key>.sha256   `<64 hex sha256>  <path relative to the entry folder>` per line, sorted, symlinks followed.
 *   INDEX.tsv  tab-separated, one entry per line; a header row names the columns (key, path, files, bytes, made_at,
 *              source); without a header the order is key, files, bytes, made-at.
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import type { LibraryEntry } from '../../src/api/types.ts'
import { shq } from '../fleet/ssh.ts'

export interface LibraryConfig {
  /** ssh destination of the library host, user@host */
  host: string
  /** the library root on that host */
  root: string
  /** folder of <key>.sha256 lists and INDEX.tsv on that host */
  sumsDir: string
  /** where the SparkMan host mounts the library root read-only; copies are read from here */
  mount: string
  /** key for the library host; default: the fleet's sshKeyPath */
  sshKeyPath: string
  /** a copy must leave at least this much of a node's disk free (GB, 10^9 bytes) */
  minFreeGB: number
  /** per-node overrides of minFreeGB */
  minFreeGBByNode: Record<string, number>
}

export type { LibraryEntry }

export interface HashLine {
  sha256: string
  /** relative to the entry folder */
  path: string
}

export interface LibraryFile extends HashLine {
  bytes: number
}

type Run = (command: string) => Promise<{ code: number; stdout: string; stderr: string }>

export const DEFAULT_MIN_FREE_GB = 200
const HF_RE = /(?:^|\/)models--([^/]+?)--([^/]+)\/snapshots\/([^/]+)$/
const KEY_RE = /^[A-Za-z0-9._+-]+(?:__[A-Za-z0-9._+-]+)*$/

export const keyOf = (path: string) => path.replace(/^\/+|\/+$/g, '').split('/').join('__')
export const pathOf = (key: string) => {
  if (!KEY_RE.test(key) || key.split('__').some((p) => p === '..' || p === '.')) throw new Error(`Not a library key: ${key}`)
  return key.split('__').join('/')
}

/** where an entry goes on a node: HF snapshots into the node's HF cache (so MODEL_ID + revision resolve), the rest under ~/models/library */
export function nodeDirFor(key: string): string {
  const p = pathOf(key)
  const hf = HF_RE.exec(p)
  if (hf) return `~/.cache/huggingface/hub/models--${hf[1]}--${hf[2]}/snapshots/${hf[3]}`
  return `~/models/library/${p}`
}

function describe(key: string, files: number, bytes: number, madeAt: string): LibraryEntry {
  const path = pathOf(key)
  const hf = HF_RE.exec(path)
  return { key, path, files, bytes, madeAt, kind: hf ? 'hf' : 'plain', repo: hf ? `${hf[1]}/${hf[2]}` : null, revision: hf ? hf[3] : null, problem: null }
}

/** `name-00003-of-00024.ext` sets in a file list that lack some of their parts: "has 1 of 24 shards (model-*.safetensors)" */
export function missingShards(paths: string[]): string | null {
  const sets = new Map<string, { total: number; have: Set<number> }>()
  for (const p of paths) {
    const m = /^(.*?)(\d+)-of-(\d+)(\.[^/]+)$/.exec(p)
    if (!m) continue
    const k = `${m[1]}*${m[4]}|${Number(m[3])}`
    const s = sets.get(k) ?? { total: Number(m[3]), have: new Set<number>() }
    s.have.add(Number(m[2]))
    sets.set(k, s)
  }
  for (const [k, s] of sets) if (s.have.size < s.total) return `has ${s.have.size} of ${s.total} shards (${k.split('|')[0]})`
  return null
}

/**
 * Rows of the library's INDEX.md marked PARTIAL, as matchers: an HF repo folder (models--org--name) with an optional
 * short revision (@abcdef12), or a plain Family/Model folder.
 */
export function partialRows(indexMd: string): { repoDir: string | null; rev: string | null; path: string | null }[] {
  const out: { repoDir: string | null; rev: string | null; path: string | null }[] = []
  for (const line of indexMd.split('\n')) {
    if (!line.startsWith('|') || !/\bPARTIAL\b/.test(line)) continue
    const cols = line.split('|').map((c) => c.trim())
    const repoDir = /models--[A-Za-z0-9._-]+--[A-Za-z0-9._-]+/.exec(line)?.[0] ?? null
    const rev = /@([0-9a-f]{7,40})\b/.exec(line)?.[1] ?? null
    const model = (cols[2] ?? '').replace(/\s*\(.*?\)\s*$/, '')
    out.push({ repoDir, rev, path: repoDir ? null : cols[1] && model ? `${cols[1]}/${model}` : null })
  }
  return out
}

/** files a safetensors index maps that the list lacks; undefined when the index can't be read (keep the first verdict) */
export function indexProblem(indexJson: string, listPaths: string[]): string | null | undefined {
  let files: string[]
  try {
    files = [...new Set(Object.values((JSON.parse(indexJson) as { weight_map?: Record<string, string> }).weight_map ?? {}))]
  } catch {
    return undefined
  }
  if (!files.length) return undefined
  const have = new Set(listPaths)
  const missing = files.filter((f) => !have.has(f))
  return missing.length ? `a partial download: its list lacks ${missing.length} of the ${files.length} files its safetensors index maps` : null
}

/** the reason an entry is not usable, or null */
export function entryProblem(e: LibraryEntry, partial: ReturnType<typeof partialRows>, listPaths: string[] | undefined): string | null {
  for (const r of partial) {
    const hit = r.repoDir ? e.path.includes(`/${r.repoDir}/`) && (!r.rev || (e.revision ?? '').startsWith(r.rev)) : r.path === e.path
    if (hit) return 'a partial download (INDEX.md says PARTIAL)'
  }
  const shards = listPaths ? missingShards(listPaths) : null
  return shards ? `a partial download: its list ${shards}` : null
}

/** `<sha256>  <path>` lines (sha256sum's text or `*` binary marker); blank lines skipped; anything else throws. */
export function parseHashList(text: string): HashLine[] {
  const out: HashLine[] = []
  const seen = new Set<string>()
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '')
    if (!line.trim()) return
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line)
    if (!m) throw new Error(`hash list line ${i + 1}: expected "<sha256>  <path>"`)
    const path = m[2].replace(/^\.\//, '')
    if (path.startsWith('/') || path.split('/').includes('..')) throw new Error(`hash list line ${i + 1}: path must stay inside the entry`)
    if (seen.has(path)) throw new Error(`hash list line ${i + 1}: ${path} listed twice`)
    seen.add(path)
    out.push({ sha256: m[1].toLowerCase(), path })
  })
  return out
}

/**
 * INDEX.tsv: one entry per line, tab-separated. A header row names the columns (key, files, bytes, made_at; others such
 * as path or source are ignored); without one the order is key, files, bytes, made-at. Rows that don't parse are skipped.
 */
export function parseIndex(text: string): LibraryEntry[] {
  const out: LibraryEntry[] = []
  let col = { key: 0, files: 1, bytes: 2, made: 3 }
  for (const raw of text.split('\n')) {
    const cols = raw.replace(/\r$/, '').split('\t')
    if (cols[0] === 'key') {
      const at = (names: string[], d: number) => { const i = cols.findIndex((c) => names.includes(c.trim().toLowerCase())); return i >= 0 ? i : d }
      col = { key: 0, files: at(['files', 'file_count', 'count'], 1), bytes: at(['bytes', 'total_bytes', 'size'], 2), made: at(['made_at', 'made-at', 'madeat'], 3) }
      continue
    }
    const files = cols[col.files] ?? ''
    const bytes = cols[col.bytes] ?? ''
    if (!/^\d+$/.test(files) || !/^\d+$/.test(bytes)) continue
    try {
      out.push(describe(cols[col.key], Number(files), Number(bytes), cols[col.made] ?? ''))
    } catch {
      // not a valid key: skip the row rather than fail the whole index
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/** The `library` block of the site config; null when the site has none. */
export function libraryConfig(file = process.env.SPARKMAN_FLEET_CONFIG ?? '/etc/sparkman/fleet.json'): LibraryConfig | null {
  if (!existsSync(file)) return null
  const cfg = JSON.parse(readFileSync(file, 'utf8')) as { sshKeyPath?: string; library?: Partial<LibraryConfig> }
  const l = cfg.library
  if (!l) return null
  if (!l.host || !l.root || !l.mount) throw new Error(`${file}: library needs host, root and mount`)
  const gb = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  const byNode: Record<string, number> = {}
  for (const [k, v] of Object.entries(l.minFreeGBByNode ?? {})) if (gb(v) !== null) byNode[k] = v
  return {
    host: l.host,
    root: l.root.replace(/\/+$/, ''),
    sumsDir: (l.sumsDir ?? `${l.root.replace(/\/+$/, '')}/.sums`).replace(/\/+$/, ''),
    mount: l.mount.replace(/\/+$/, ''),
    sshKeyPath: l.sshKeyPath ?? cfg.sshKeyPath ?? '/root/.ssh/id_ed25519',
    minFreeGB: gb(l.minFreeGB) ?? DEFAULT_MIN_FREE_GB,
    minFreeGBByNode: byNode,
  }
}

export function sshRun(host: string, keyPath: string): Run {
  return (command) =>
    new Promise((resolve, reject) => {
      execFile('ssh', ['-i', keyPath, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=10', host, command], { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err && typeof (err as NodeJS.ErrnoException).code === 'string') return reject(err)
        const code = err ? ((err as { code?: number }).code ?? 1) : 0
        resolve({ code: typeof code === 'number' ? code : 1, stdout, stderr })
      })
    })
}

const CACHE_MS = 60_000

/** of a hash list only the names that say whether a model is complete: a list of a million other files can have 150 MB */
const WEIGHTS = `sed -nE '/\\.safetensors|[0-9]-of-[0-9]/s/^.{66}//p'`

export class Library {
  readonly cfg: LibraryConfig
  private run: Run
  private cache = new Map<string, { at: number; value: unknown }>()

  constructor(cfg: LibraryConfig, run?: Run) {
    this.cfg = cfg
    this.run = run ?? sshRun(cfg.host, cfg.sshKeyPath)
  }

  private async cached<T>(k: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(k)
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T
    const value = await load()
    this.cache.set(k, { at: Date.now(), value })
    return value
  }

  private async read(file: string): Promise<string> {
    const r = await this.run(`cat ${shq(file)}`)
    if (r.code !== 0) throw new Error(`library: cannot read ${file.split('/').pop()} (${r.stderr.trim() || `exit ${r.code}`})`)
    return r.stdout
  }

  /** every entry in INDEX.tsv, each with `problem` set when it is a partial download (one ssh call) */
  entries(): Promise<LibraryEntry[]> {
    return this.cached('index', async () => {
      const MARK = '@@sparkman-library@@'
      const r = await this.run(`cd ${shq(this.cfg.sumsDir)} && cat INDEX.tsv && echo ${MARK} md && { cat ${shq(`${this.cfg.root}/INDEX.md`)} 2>/dev/null || true; } && for f in *.sha256; do echo "${MARK} list $f"; ${WEIGHTS} "$f"; done`)
      if (r.code !== 0) throw new Error(`library: cannot read the index (${r.stderr.trim() || `exit ${r.code}`})`)
      const parts = r.stdout.split(`${MARK} `)
      const index = parseIndex(parts[0])
      let md = ''
      const lists = new Map<string, string[]>()
      for (const part of parts.slice(1)) {
        const nl = part.indexOf('\n')
        const head = part.slice(0, nl)
        const body = part.slice(nl + 1)
        if (head === 'md') md = body
        else if (head.startsWith('list ')) lists.set(head.slice(5).replace(/\.sha256$/, ''), body.split('\n').filter(Boolean).map((l) => l.replace(/^\.\//, '')))
      }
      const partial = partialRows(md)
      const out = index.map((e) => ({ ...e, problem: lists.has(e.key) ? entryProblem(e, partial, lists.get(e.key)) : 'no hash list file' }))
      // shard names can mislead (a repo may number 62 shards "of-00063" and name the last one differently): where the
      // entry has a safetensors index, the files it maps decide
      const recheck = out.filter((e) => e.problem?.includes('shards') && lists.get(e.key)?.includes('model.safetensors.index.json'))
      if (recheck.length) {
        const cmd = recheck.map((e) => `echo ${MARK} ${e.key}; cat ${shq(`${this.cfg.root}/${e.path}/model.safetensors.index.json`)}`).join('; ')
        const j = await this.run(cmd)
        for (const part of j.stdout.split(`${MARK} `).slice(1)) {
          const nl = part.indexOf('\n')
          const e = out.find((x) => x.key === part.slice(0, nl))
          if (!e) continue
          const v = indexProblem(part.slice(nl + 1), lists.get(e.key) ?? [])
          if (v !== undefined) e.problem = v
        }
      }
      return out
    })
  }

  /** one usable entry by key; throws for an unknown key or a partial download */
  async entry(key: string): Promise<LibraryEntry> {
    pathOf(key)
    const e = (await this.entries()).find((x) => x.key === key)
    if (!e) throw new Error(`No library entry ${key} (or it has no hash list yet)`)
    if (e.problem) throw new Error(`Library entry ${e.path} is ${e.problem}; it can't be served`)
    return e
  }

  hashList(key: string): Promise<HashLine[]> {
    pathOf(key)
    return this.cached(`list:${key}`, async () => {
      const lines = parseHashList(await this.read(`${this.cfg.sumsDir}/${key}.sha256`))
      if (!lines.length) throw new Error(`library: the hash list of ${key} is empty`)
      return lines
    })
  }

  /** the list with each file's size in the library (symlinks followed), for budgets, compares and progress */
  files(key: string): Promise<LibraryFile[]> {
    return this.cached(`files:${key}`, async () => {
      const list = await this.hashList(key)
      const dir = `${this.cfg.root}/${pathOf(key)}`
      const r = await this.run(`cd ${shq(dir)} && find -L . -type f -printf '%s\\t%P\\n'`)
      if (r.code !== 0) throw new Error(`library: cannot list ${pathOf(key)} (${r.stderr.trim() || `exit ${r.code}`})`)
      const sizes = new Map<string, number>()
      for (const line of r.stdout.split('\n')) {
        const tab = line.indexOf('\t')
        if (tab > 0) sizes.set(line.slice(tab + 1), Number(line.slice(0, tab)))
      }
      return list.map((h) => {
        const bytes = sizes.get(h.path)
        if (bytes === undefined) throw new Error(`library: ${h.path} is in the hash list of ${key} but not in the entry folder`)
        return { ...h, bytes }
      })
    })
  }

  /** the folder to copy from on the SparkMan host (the read-only mount) */
  sourceDir(key: string): string {
    return `${this.cfg.mount}/${pathOf(key)}`
  }

  /** GB a copy must leave free on this node */
  minFreeGB(nodeId: string): number {
    return this.cfg.minFreeGBByNode[nodeId] ?? this.cfg.minFreeGB
  }
}
