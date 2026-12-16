/**
 * Model cleanup on one node (see cleanup.ts for the rule):
 *   pnpm -s models:clean --node <id> [--dry-run | --apply] [--free <GB>] [--scan-home] [--root <dir>]...
 *                        [--out <file>] [--json <file>] [--db <fleet.db>] [--hash-cache <dir>]
 *   --dry-run (default)  report every model folder: size, bytes it would really free, library entry, in use, verdict
 *   --apply              re-hash everything (no cache), then remove the removable folders (with --free, only until
 *                        that many GB are freed, oldest read first), re-checking mounts and files right before each
 *   --scan-home          also look for model folders anywhere under the home folder and /var/tmp
 *   --within <dir>       only consider folders inside <dir> (one cache root, a test folder)
 * Reads the site config (SPARKMAN_FLEET_CONFIG, default /etc/sparkman/fleet.json) for the nodes and the `library`
 * block, and the launchers from fleet.db (--db, else $SPARKMAN_FLEET_DB_DIR/fleet.db, else /var/lib/sparkman/fleet.db).
 * Dry-run hashes are cached per node (--hash-cache, default <fleet.db folder>/model-hashes) and reused while a file's
 * size, mtime, ctime and inode are unchanged.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { loadFleetConfig } from '../fleet/config.ts'
import { createSshRunner } from '../fleet/ssh.ts'
import { applyPlan, formatPlan, gb, nodeCallVia, planCleanup, type HashCache, type LauncherRef } from './cleanup.ts'
import { Library, libraryConfig } from './library.ts'

const USAGE = 'usage: pnpm -s models:clean --node <id> [--dry-run | --apply] [--free <GB>] [--scan-home] [--root <dir>]... [--within <dir>] [--out <file>] [--json <file>] [--db <fleet.db>] [--hash-cache <dir>]'

function fail(msg: string, code = 2): never {
  console.error(msg)
  process.exit(code)
}

function parse(argv: string[]) {
  const o = { node: '', apply: false, free: undefined as number | undefined, scanHome: false, roots: [] as string[], within: '', out: '', json: '', db: '', cache: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => argv[++i] ?? fail(`${a} needs a value\n${USAGE}`)
    if (a === '--node') o.node = val()
    else if (a === '--dry-run') o.apply = false
    else if (a === '--apply') o.apply = true
    else if (a === '--free') {
      const n = Number(val())
      if (!(n > 0)) fail('--free takes a positive number of GB')
      o.free = n
    } else if (a === '--scan-home') o.scanHome = true
    else if (a === '--root') o.roots.push(val())
    else if (a === '--within') o.within = val()
    else if (a === '--out') o.out = val()
    else if (a === '--json') o.json = val()
    else if (a === '--db') o.db = val()
    else if (a === '--hash-cache') o.cache = val()
    else if (a === '-h' || a === '--help') fail(USAGE, 0)
    else fail(`unknown argument ${a}\n${USAGE}`)
  }
  if (!o.node) fail(USAGE)
  return o
}

/** one JSON file per node: absolute path -> [sha256, size, mtime ns, ctime ns, inode] */
function fileCache(dir: string): HashCache {
  const data = new Map<string, Record<string, [string, number, string, string, number]>>()
  const load = (node: string) => {
    if (!data.has(node)) {
      const f = path.join(dir, `${node}.json`)
      data.set(node, existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {})
    }
    return data.get(node)!
  }
  return {
    get: (node, p) => load(node)[p],
    set: (node, p, v) => void (load(node)[p] = v),
    save() {
      mkdirSync(dir, { recursive: true })
      for (const [node, v] of data) {
        const f = path.join(dir, `${node}.json`)
        writeFileSync(`${f}.tmp`, JSON.stringify(v))
        renameSync(`${f}.tmp`, f)
      }
    },
  }
}

function readLaunchers(file: string): LauncherRef[] {
  if (!existsSync(file)) fail(`no fleet database at ${file} (set --db or SPARKMAN_FLEET_DB_DIR)`, 1)
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return (db.prepare('SELECT data FROM launchers').all() as { data: string }[]).map((r) => JSON.parse(r.data) as LauncherRef)
  } finally {
    db.close()
  }
}

async function main() {
  const o = parse(process.argv.slice(2))
  const fleet = loadFleetConfig()
  if (!fleet) fail('no site config (SPARKMAN_FLEET_CONFIG)', 1)
  if (!fleet.hosts.some((h) => h.id === o.node)) fail(`${o.node} is not a node in the site config`, 1)
  const libCfg = libraryConfig()
  if (!libCfg) fail('the site config has no `library` block', 1)
  const dbFile = o.db || path.join(process.env.SPARKMAN_FLEET_DB_DIR || '/var/lib/sparkman', 'fleet.db')
  const cacheDir = o.cache || path.join(path.dirname(dbFile), 'model-hashes')
  const ssh = createSshRunner(fleet.sshUser, fleet.sshKeyPath)
  const target = (id: string) => {
    const h = fleet.hosts.find((x) => x.id === id)
    if (!h) throw new Error(`${id} is not in the site config`)
    return { id: h.id, ip: h.ip }
  }
  const call = nodeCallVia((host, command, input, timeoutMs) => ssh.run(target(host), command, { input, timeoutMs }))
  const log = (s: string) => console.error(`[models:clean ${new Date().toTimeString().slice(0, 8)}] ${s}`)
  try {
    const library = new Library(libCfg)
    const plan = await planCleanup(
      { node: o.node, floorBytes: library.minFreeGB(o.node) * 1e9, roots: o.roots.length ? o.roots : undefined, scanHome: o.scanHome, within: o.within || undefined, useCache: !o.apply, freeBytes: o.free !== undefined ? o.free * 1e9 : undefined, log },
      { call, library, launchers: readLaunchers(dbFile), cache: fileCache(cacheDir) },
    )
    const text = formatPlan(plan, o.apply ? 'apply' : 'dry-run')
    if (o.out) writeFileSync(o.out, text)
    if (o.json) writeFileSync(o.json, JSON.stringify(plan, null, 1))
    process.stdout.write(text)
    if (o.apply) {
      const res = await applyPlan(plan, call, log)
      const freed = res.reduce((a, r) => a + (r.freed ?? 0), 0)
      const pct = plan.selectedBytes ? ((freed - plan.selectedBytes) / plan.selectedBytes) * 100 : 0
      console.log(`applied: removed ${res.filter((r) => r.ok).length} of ${res.length}; df shows ${gb(freed)} freed (${freed} bytes; plan ${plan.selectedBytes} bytes, ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`)
      if (res.some((r) => !r.ok)) process.exitCode = 1
    }
  } finally {
    ssh.close()
  }
}

main().catch((e) => fail(`models:clean: ${(e as Error).message}`, 1))
