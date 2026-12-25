/**
 * Deploy a library entry to the nodes of a launcher before it starts.
 *
 * Per node, in launcher order: list the node folder and compare it with the entry's hash list (names and sizes);
 * check the disk budget for everything that has to be copied, on every node, before a byte moves; copy what is missing
 * or the wrong size from the library mount on the SparkMan host with rsync over SSH (a new folder is written as
 * `<folder>.part` and renamed only after its check passes); then sha256 every listed file on the node, 8 at a time.
 * A file that fails the check stops the deploy with its name. With `repair`, files that fail a first check are
 * copied again before the final one. Nothing on a node is ever deleted.
 *
 * The check releases each file from the node's memory again. On a node whose GPU shares the system memory, files the
 * kernel keeps cached count as used: an engine that asks CUDA how much is free right after the check would find little.
 *
 * A verified folder is recorded in the node's manifest (MANIFEST below), so a cleanup can tell SparkMan's copies
 * from everything else.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import type { ModelDeploy } from '../../src/api/types.ts'
import { shq } from '../fleet/ssh.ts'
import type { Library, LibraryFile } from './library.ts'

/** on each node: { version: 1, copies: { "<absolute folder>": { key, files, bytes, verifiedAt, origin } } } */
export const MANIFEST = '~/.cache/sparkman/models.json'
export interface ManifestCopy {
  key: string
  files: number
  bytes: number
  /** ISO time of the last full sha256 check that passed */
  verifiedAt: string
  /** copied by SparkMan, or found already in place and verified */
  origin: 'copied' | 'verified'
}

export const HASH_PARALLEL = 8

export interface DeployNode {
  id: string
  ip: string
}

export interface DeployerDeps {
  library: Library
  sshUser: string
  sshKeyPath: string
  /** a short command on a node (the fleet's multiplexed SSH) */
  sh(id: string, command: string, opts?: { timeoutMs?: number; input?: string }): Promise<{ code: number; stdout: string }>
  /** start a local process (tests swap it) */
  spawn?: (cmd: string, args: string[]) => ChildProcess
  now?: () => number
}

export interface DeployRequest {
  key: string
  /** the node folder: absolute or ~/ */
  dir: string
  nodes: DeployNode[]
  repair?: boolean
  signal?: AbortSignal
  onProgress?: (p: ModelDeploy) => void
}

/** `~/x` -> "$HOME"/'x' for the node's shell; everything else quoted */
export const shellDir = (dir: string) => (dir === '~/' ? '"$HOME"' : dir.startsWith('~/') ? `"$HOME"/${shq(dir.slice(2))}` : shq(dir))
/** the same folder as rsync's remote path (relative paths are under the user's home) */
export const rsyncDir = (dir: string) => (dir.startsWith('~/') ? dir.slice(2) : dir)

export interface NodeState {
  /** which folder holds the files: the final one, an unfinished .part, or none yet */
  where: 'final' | 'part' | 'none'
  sizeBytes: number
  availBytes: number
  files: Map<string, number>
}

/** output of INSPECT_SCRIPT */
export function parseInspect(text: string): NodeState {
  const st: NodeState = { where: 'none', sizeBytes: 0, availBytes: 0, files: new Map() }
  for (const line of text.split('\n')) {
    if (line.startsWith('where ')) st.where = line.slice(6).trim() as NodeState['where']
    else if (line.startsWith('df ')) {
      const [size, avail] = line.slice(3).trim().split(/\s+/).map(Number)
      st.sizeBytes = size
      st.availBytes = avail
    } else if (line.startsWith('f ')) {
      const tab = line.indexOf('\t')
      if (tab > 2) st.files.set(line.slice(tab + 1), Number(line.slice(2, tab)))
    }
  }
  if (!st.sizeBytes) throw new Error('could not read the disk size')
  return st
}

/** which listed files a node lacks or holds at the wrong size */
export function compareFiles(list: LibraryFile[], have: Map<string, number>): { need: LibraryFile[]; present: LibraryFile[] } {
  const need: LibraryFile[] = []
  const present: LibraryFile[] = []
  for (const f of list) (have.get(f.path) === f.bytes ? present : need).push(f)
  return { need, present }
}

export const GB = (b: number) => `${(b / 1e9).toFixed(1)} GB`

/** null when the copy fits (leaves at least minFreeGB free); otherwise why not */
export function budgetProblem(node: string, st: { availBytes: number }, needBytes: number, minFreeGB: number): string | null {
  if (needBytes <= 0) return null
  const after = st.availBytes - needBytes
  if (after >= minFreeGB * 1e9) return null
  return `Not enough room on ${node}: copying ${GB(needBytes)} would leave ${GB(Math.max(0, after))} free, under the ${minFreeGB} GB floor. ${GB(st.availBytes)} is free now.`
}

/** bytes sent so far from one rsync --info=progress2 frame */
export function rsyncBytes(frame: string): number | null {
  const m = /^\s*([\d,]+)B?\s+\d+%/.exec(frame)
  return m ? Number(m[1].replace(/,/g, '')) : null
}

/** bytes/s over the last `windowMs` of (time, bytes) samples */
export function rateOf(samples: { t: number; b: number }[], windowMs = 10_000): number | null {
  if (samples.length < 2) return null
  const last = samples[samples.length - 1]
  const first = samples.find((s) => last.t - s.t <= windowMs) ?? samples[0]
  return last.t > first.t ? ((last.b - first.b) * 1000) / (last.t - first.t) : null
}

export interface HashResult {
  passed: number
  failed: { path: string; why: 'differs' | 'missing' | 'unreadable' }[]
  complete: boolean
}

/** output of HASH_SCRIPT: `P <bytes>` progress, `R <ok|bad|missing|error> <path>` per file, `END` */
export function parseHashOutput(text: string): HashResult {
  const r: HashResult = { passed: 0, failed: [], complete: false }
  for (const line of text.split('\n')) {
    if (line === 'END') r.complete = true
    const m = /^R (ok|bad|missing|error) (.+)$/.exec(line)
    if (!m) continue
    if (m[1] === 'ok') r.passed++
    else r.failed.push({ path: m[2], why: m[1] === 'bad' ? 'differs' : m[1] === 'missing' ? 'missing' : 'unreadable' })
  }
  return r
}

const INSPECT_SCRIPT = (dir: string) => `D=${shellDir(dir)}; P="$D.part"
if [ -d "$D" ]; then echo "where final"; T="$D"; elif [ -d "$P" ]; then echo "where part"; T="$P"; else echo "where none"; T=; fi
A="$D"; while [ ! -e "$A" ]; do A=$(dirname "$A"); done
echo "df $(df -B1 --output=size,avail "$A" | tail -1)"
if [ -n "$T" ]; then cd "$T" && find -L . -type f -printf 'f %s\\t%P\\n'; fi
exit 0`

/** sha256 of the listed files (stdin: `<sha>  <path>` lines), HASH_PARALLEL at a time */
export const HASH_PY = `
import hashlib, os, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
os.chdir(sys.argv[1])
items = []
for line in sys.stdin:
    line = line.rstrip('\\n')
    if len(line) > 66:
        items.append((line[:64].lower(), line[66:]))
lock = threading.Lock()
state = {'done': 0, 'last': 0.0}
def release(fd):
    try:
        os.fdatasync(fd)  # what isn't on the disk yet (a file just copied) can't be released
        os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
    except OSError:
        pass
def one(it):
    want, path = it
    try:
        h = hashlib.sha256()
        buf = bytearray(16 << 20)
        mv = memoryview(buf)
        with open(path, 'rb', buffering=0) as f:
            try:
                while True:
                    n = f.readinto(buf)
                    if not n:
                        break
                    h.update(mv[:n])
                    with lock:
                        state['done'] += n
                        now = time.time()
                        if now - state['last'] > 1:
                            state['last'] = now
                            print('P', state['done'], flush=True)
            finally:
                release(f.fileno())
        r = 'ok' if h.hexdigest() == want else 'bad'
    except FileNotFoundError:
        r = 'missing'
    except Exception:
        r = 'error'
    with lock:
        print('R', r, path, flush=True)
with ThreadPoolExecutor(int(sys.argv[2])) as ex:
    list(ex.map(one, items))
print('P', state['done'])
print('END', flush=True)
`

const FINALIZE_SCRIPT = (dir: string, fromPart: boolean) => `set -e
D=${shellDir(dir)}; P="$D.part"
${fromPart ? `[ -e "$D" ] && { echo "$D appeared while copying; left $P as it is"; exit 3; }
mv -T "$P" "$D"` : ''}
case "$D" in */snapshots/*) R="$(dirname "$(dirname "$D")")/refs"; mkdir -p "$R"; [ -e "$R/main" ] || printf %s "$(basename "$D")" > "$R/main";; esac
cd "$D"; echo "$PWD"`

const MANIFEST_PY = `
import json, os, sys, time
p = os.path.expanduser('~/.cache/sparkman/models.json')
os.makedirs(os.path.dirname(p), exist_ok=True)
try:
    m = json.load(open(p))
except Exception:
    m = {}
m['version'] = 1
c = m.setdefault('copies', {})
d = os.path.realpath(sys.argv[1])
prev = c.get(d) or {}
# a copy SparkMan made stays 'copied' when a later start only checks it
origin = 'copied' if prev.get('key') == sys.argv[2] and prev.get('origin') == 'copied' else sys.argv[5]
c[d] = {'key': sys.argv[2], 'files': int(sys.argv[3]), 'bytes': int(sys.argv[4]), 'verifiedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'origin': origin}
t = p + '.tmp'
with open(t, 'w') as f:
    json.dump(m, f, indent=1, sort_keys=True)
os.replace(t, p)
`

export class DeployError extends Error {}

export class ModelDeployer {
  readonly library: Library
  private deps: DeployerDeps
  private spawn: (cmd: string, args: string[]) => ChildProcess
  private now: () => number

  constructor(deps: DeployerDeps) {
    this.deps = deps
    this.library = deps.library
    this.spawn = deps.spawn ?? ((cmd, args) => nodeSpawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] }))
    this.now = deps.now ?? Date.now
  }

  private sshOpts(): string[] {
    return ['-i', this.deps.sshKeyPath, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4']
  }

  /** run a local process; resolve with its exit code; kill it on abort */
  private proc(cmd: string, args: string[], input: string | null, signal: AbortSignal | undefined, onOut: (chunk: string) => void): Promise<{ code: number; err: string }> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DeployError('Copy cancelled'))
      const child = this.spawn(cmd, args)
      let err = ''
      const abort = () => child.kill('SIGTERM')
      signal?.addEventListener('abort', abort, { once: true })
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (d: string) => onOut(d))
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (d: string) => (err = (err + d).slice(-4000)))
      child.on('error', (e) => {
        signal?.removeEventListener('abort', abort)
        reject(e)
      })
      child.on('close', (code) => {
        signal?.removeEventListener('abort', abort)
        if (signal?.aborted) reject(new DeployError('Copy cancelled'))
        else resolve({ code: code ?? 1, err })
      })
      if (input !== null) child.stdin?.end(input)
      else child.stdin?.end()
    })
  }

  /** Deploy and verify on every node; throws DeployError with a message for the launcher row. */
  async deploy(req: DeployRequest): Promise<ModelDeploy> {
    const { key, dir, nodes } = req
    const p: ModelDeploy = { key, dir, phase: 'checking', host: null, hosts: nodes.map((n) => n.id), verified: [], bytesDone: 0, bytesTotal: 0, rate: null, hashDone: 0, hashTotal: 0, error: null, startedAt: this.now(), updatedAt: this.now() }
    let lastEmit = 0
    const emit = (force = false) => {
      p.updatedAt = this.now()
      if (force || p.updatedAt - lastEmit >= 1000) {
        lastEmit = p.updatedAt
        req.onProgress?.({ ...p, hosts: [...p.hosts], verified: [...p.verified] })
      }
    }
    const fail = (msg: string): never => {
      p.phase = 'failed'
      p.error = msg
      emit(true)
      throw new DeployError(msg)
    }
    try {
      emit(true)
      await this.library.entry(key).catch((e: Error) => fail(e.message))
      const files = await this.library.files(key).catch((e: Error) => fail(e.message))
      const total = files.reduce((s, f) => s + f.bytes, 0)
      // look at every node first: nothing is copied unless the whole launcher fits
      const states: { node: DeployNode; st: NodeState; need: LibraryFile[] }[] = []
      for (const node of nodes) {
        p.host = node.id
        emit(true)
        const r = await this.deps.sh(node.id, 'bash -s', { input: INSPECT_SCRIPT(dir), timeoutMs: 60_000 })
        if (r.code !== 0) fail(`Couldn't read ${dir} on ${node.id} (exit ${r.code})`)
        let st: NodeState
        try {
          st = parseInspect(r.stdout)
        } catch (e) {
          return fail(`Couldn't read ${dir} on ${node.id}: ${(e as Error).message}`)
        }
        states.push({ node, st, need: compareFiles(files, st.files).need })
      }
      for (const { node, st, need } of states) {
        const problem = budgetProblem(node.id, st, need.reduce((s, f) => s + f.bytes, 0), this.library.minFreeGB(node.id))
        if (problem) fail(problem)
      }
      for (const s of states) {
        const { node } = s
        let need = s.need
        p.host = node.id
        const fromPart = s.st.where !== 'final'
        const target = fromPart ? `${dir}.part` : dir
        if (req.repair && s.st.where !== 'none' && need.length < files.length) {
          // check what is there first, so a file that changed in place is copied again
          const first = await this.hash(node, target, files.filter((f) => !need.includes(f)), p, emit, req.signal)
          const bad = new Set(first.failed.map((f) => f.path))
          need = [...need, ...files.filter((f) => bad.has(f.path))]
        }
        if (need.length) await this.copy(node, target, need, p, emit, req.signal, fail)
        const res = await this.hash(node, target, files, p, emit, req.signal)
        if (!res.complete) fail(`Hash check on ${node.id} stopped before the end`)
        if (res.failed.length) {
          const f = res.failed[0]
          const more = res.failed.length > 1 ? ` (and ${res.failed.length - 1} more)` : ''
          fail(`Hash check failed on ${node.id}: ${f.path} ${f.why === 'differs' ? 'does not match the library' : `is ${f.why}`}${more}. Run Copy model to nodes in the launcher's menu to repair it.`)
        }
        const fin = await this.deps.sh(node.id, 'bash -s', { input: FINALIZE_SCRIPT(dir, fromPart), timeoutMs: 60_000 })
        if (fin.code !== 0) fail(`Couldn't finish ${dir} on ${node.id}: ${fin.stdout.trim() || `exit ${fin.code}`}`)
        const abs = fin.stdout.trim().split('\n').pop() ?? ''
        await this.deps.sh(node.id, `python3 -c ${shq(MANIFEST_PY)} ${shq(abs)} ${shq(key)} ${files.length} ${total} ${need.length ? 'copied' : 'verified'}`, { timeoutMs: 30_000 })
        p.verified.push(node.id)
        emit(true)
      }
      p.phase = 'verified'
      p.host = null
      p.rate = null
      emit(true)
      return { ...p }
    } catch (e) {
      if (p.phase !== 'failed') {
        p.phase = 'failed'
        p.error = e instanceof Error ? e.message : String(e)
        emit(true)
      }
      throw e instanceof DeployError ? e : new DeployError(p.error ?? 'Model copy failed')
    }
  }

  private async copy(node: DeployNode, target: string, need: LibraryFile[], p: ModelDeploy, emit: (f?: boolean) => void, signal: AbortSignal | undefined, fail: (m: string) => never): Promise<void> {
    const mk = await this.deps.sh(node.id, `mkdir -p ${shellDir(target)}`, { timeoutMs: 30_000 })
    if (mk.code !== 0) fail(`Couldn't create ${target} on ${node.id}`)
    p.phase = 'copying'
    p.bytesDone = 0
    p.bytesTotal = need.reduce((s, f) => s + f.bytes, 0)
    p.rate = null
    emit(true)
    const samples: { t: number; b: number }[] = [{ t: this.now(), b: 0 }]
    let buf = ''
    const ssh = ['ssh', ...this.sshOpts()].map((a) => (/[\s"'$]/.test(a) ? shq(a) : a)).join(' ')
    const args = ['-aL', '-W', '--partial', '--chmod=Du+rwx,Fu+rw', '--no-human-readable', '--info=progress2', '--no-inc-recursive', '--files-from=-', '-e', ssh, `${this.library.sourceDir(p.key)}/`, `${this.deps.sshUser}@${node.ip}:${rsyncDir(target)}/`]
    const r = await this.proc('rsync', args, need.map((f) => f.path).join('\n') + '\n', signal, (chunk) => {
      buf += chunk
      const frames = buf.split(/[\r\n]/)
      buf = frames.pop() ?? ''
      for (const fr of frames) {
        const b = rsyncBytes(fr)
        if (b === null) continue
        p.bytesDone = Math.min(b, p.bytesTotal)
        samples.push({ t: this.now(), b })
        while (samples.length > 2 && samples[samples.length - 1].t - samples[0].t > 30_000) samples.shift()
        p.rate = rateOf(samples)
        emit()
      }
    })
    if (r.code !== 0) fail(`Copy to ${node.id} failed (rsync exit ${r.code}): ${r.err.trim().split('\n').pop() ?? ''}`)
    p.bytesDone = p.bytesTotal
    emit(true)
  }

  private async hash(node: DeployNode, target: string, files: LibraryFile[], p: ModelDeploy, emit: (f?: boolean) => void, signal: AbortSignal | undefined): Promise<HashResult> {
    p.phase = 'hashing'
    p.hashDone = 0
    p.hashTotal = files.reduce((s, f) => s + f.bytes, 0)
    p.rate = null
    emit(true)
    let out = ''
    let buf = ''
    const t0 = this.now()
    const cmd = `cd ${shellDir(target)} && python3 -c ${shq(HASH_PY)} . ${HASH_PARALLEL}`
    const r = await this.proc('ssh', [...this.sshOpts(), `${this.deps.sshUser}@${node.ip}`, cmd], files.map((f) => `${f.sha256}  ${f.path}`).join('\n') + '\n', signal, (chunk) => {
      out += chunk
      buf += chunk
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const l of lines) {
        if (!l.startsWith('P ')) continue
        p.hashDone = Number(l.slice(2))
        const dt = this.now() - t0
        p.rate = dt > 0 ? (p.hashDone * 1000) / dt : null
        emit()
      }
    })
    const res = parseHashOutput(out)
    if (r.code !== 0 && !res.complete) throw new DeployError(`Hash check couldn't run on ${node.id} (exit ${r.code}): ${r.err.trim().split('\n').pop() ?? ''}`)
    p.hashDone = p.hashTotal
    emit(true)
    return res
  }
}
