import { randomBytes } from 'node:crypto'
import type { Engine, Launcher, LauncherInput, LauncherModel, LauncherState, ModelCap, ModelDeploy } from '../../src/api/types.ts'
import { publicId } from '../../src/lib/model-names.ts'
import { ORG_RE } from '../bench/logos.ts'
import type { ModelDeployer } from '../models/deploy.ts'
import { nodeDirFor, pathOf } from '../models/library.ts'
import type { FleetDb } from './db.ts'
import type { EngineKeys } from './engine-keys.ts'
import { sameProject, type Span } from './quiet.ts'
import { shq } from './ssh.ts'

/**
 * Models started by the user's own scripts, the way they already run them by hand: SparkMan runs start.sh
 * detached on the head (so it outlives SSH and SparkMan restarts), runs stop.sh to end it, and watches the
 * port. Ranks, containers and engine flags all stay in the scripts, so multi-node rings need nothing here
 * beyond knowing which nodes they occupy.
 */
export interface LaunchHost {
  nodes(): { id: string; ip: string; status: string; drained: boolean }[]
  sh(id: string, command: string, opts?: { timeoutMs?: number; input?: string }): Promise<{ code: number; stdout: string }>
  activity(text: string, nodeId: string | null): void
  changed(topic: 'deployments' | 'nodes' | 'activity'): void
  /** in words, when one of these nodes ended a model for lack of memory since then */
  memoryStop?(nodeIds: string[], since: number): string | null
}

/** a time its scripts ran, on the nodes it had then */
export interface LauncherRun extends Span {
  nodeIds: string[]
}

interface Stored extends LauncherInput {
  id: string
  state: LauncherState
  detail: string | null
  startedAt: number | null
  models: string[]
  engine: Engine
  contextLength: number
  /** consecutive probes a serving model didn't answer */
  misses: number
  /** undefined on launchers saved before these existed */
  lastStartedAt?: number | null
  archived?: boolean
  /** the last hour's runs */
  runs?: LauncherRun[]
}

/** a start script that exits 0 (containers detached) gets this long to answer on its port */
export const LOAD_TIMEOUT_MS = 60 * 60_000
export const STOP_TIMEOUT_S = 15 * 60
const MISSES_DOWN = 3
/** states in which its scripts have started and aren't known to be gone */
const RUNNING: LauncherState[] = ['starting', 'serving', 'down', 'stopping']
const RUNS_KEPT_MS = 60 * 60_000
const MAX_NODES = 8
const LOG_LINES = 400
const PROBE_MS = 2500
/** a Spark short of memory may send its log late: a model that went down is looked up this many probes long */
const MISSES_LOOKED_UP = 60
/** how far back to look for the reason when SparkMan hasn't seen the model answer itself */
const LOOK_BACK_MS = 5 * 60_000

/** what a running launcher can't change */
const LOCKED = ['nodeIds', 'dir', 'startScript', 'stopScript', 'port', 'sudo', 'model', 'engineKey'] as const
const CAPS: ModelCap[] = ['tools', 'thinking', 'images']
const DIR_RE = /^(~\/|\/)[A-Za-z0-9._/+-]*$/
const SCRIPT_RE = /^[A-Za-z0-9._+-]+\.sh$/

/** the run directory on the head, under the SSH user's home */
const RUN = '"$HOME"/.cache/sparkman/launch'
/** where the head keeps engine keys (0700 folder, 0600 files), under the SSH user's home */
const KEYS = '"$HOME"/.cache/sparkman/keys'

/** `~/x` → "$HOME"/'x' so the head's shell expands the home, everything else quoted */
const dirArg = (dir: string) => (dir === '~/' ? '"$HOME"' : dir.startsWith('~/') ? `"$HOME"/${shq(dir.slice(2))}` : shq(dir))

/** engine from /v1/models owned_by; whatever the scripts start otherwise */
export function engineOf(ownedBy: string | undefined): Engine {
  const o = (ownedBy ?? '').toLowerCase()
  if (o.includes('vllm')) return 'vLLM'
  if (o.includes('sglang')) return 'SGLang'
  if (o.includes('tensorfold')) return 'TensorFold'
  if (o.includes('llama')) return 'llama.cpp'
  return 'Script'
}

/** ANSI colours out, progress-bar redraws (\r) collapsed to their last frame */
export function cleanLog(text: string): string {
  // eslint-disable-next-line no-control-regex
  const noAnsi = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '')
  return noAnsi.split('\n').map((l) => l.split('\r').filter(Boolean).pop() ?? '').join('\n')
}

export function validateLauncher(input: Partial<LauncherInput>, known: (id: string) => boolean): LauncherInput {
  const name = String(input.name ?? '').trim()
  if (!name || name.length > 64) throw new Error('Name is required (64 characters at most)')
  const nodeIds = Array.isArray(input.nodeIds) ? [...new Set(input.nodeIds.map(String))] : []
  if (!nodeIds.length) throw new Error('Pick the head node')
  if (nodeIds.length > MAX_NODES) throw new Error(`At most ${MAX_NODES} nodes`)
  const unknown = nodeIds.find((id) => !known(id))
  if (unknown) throw new Error(`Unknown node ${unknown}`)
  const dir = String(input.dir ?? '').trim().replace(/(.)\/+$/, '$1')
  if (!DIR_RE.test(dir) || dir.split('/').includes('..')) throw new Error('Folder must be an absolute path or start with ~/ (letters, digits, . _ - + /)')
  const startScript = String(input.startScript ?? '').trim()
  if (!SCRIPT_RE.test(startScript)) throw new Error('Start script must be a file name ending in .sh, in that folder')
  const stop = input.stopScript == null ? '' : String(input.stopScript).trim()
  if (stop && !SCRIPT_RE.test(stop)) throw new Error('Stop script must be a file name ending in .sh, in that folder')
  const port = Number(input.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port must be 1–65535')
  const notes = String(input.notes ?? '').slice(0, 500)
  const maxOutput = input.maxOutput == null || String(input.maxOutput) === '' ? null : Number(input.maxOutput)
  if (maxOutput !== null && (!Number.isInteger(maxOutput) || maxOutput < 1 || maxOutput > 10_000_000)) throw new Error('Max output must be a whole number of tokens')
  const contextWindow = input.contextWindow == null || String(input.contextWindow) === '' ? null : Number(input.contextWindow)
  if (contextWindow !== null && (!Number.isInteger(contextWindow) || contextWindow < 1 || contextWindow > 100_000_000)) throw new Error('Context window must be a whole number of tokens')
  const project = String(input.project ?? '').trim()
  if (project.length > 40) throw new Error('Project: 40 characters at most')
  const words = (v: unknown, what: string, most: number) => {
    const s = String(v ?? '').trim().replace(/\s+/g, ' ')
    if (s.length > most) throw new Error(`${what}: ${most} characters at most`)
    return s
  }
  const title = words(input.title, 'Title', 60)
  if (title && !publicId(title)) throw new Error('Title needs letters or digits')
  const build = words(input.build, 'Build', 80)
  const version = words(input.version, 'Version', 60)
  const maker = words(input.maker, 'Maker', 96)
  if (maker && !ORG_RE.test(maker)) throw new Error('Maker must be the name of a Hugging Face organization')
  const caps = CAPS.filter((c) => Array.isArray(input.caps) && input.caps.includes(c))
  return { name, title, build, version, maker, nodeIds, dir, startScript, stopScript: stop || null, port, sudo: input.sudo === true, caps, maxOutput, contextWindow, notes, project, model: validateModel(input.model), engineKey: input.engineKey === true }
}

/** an entry key as people say it: org/name@rev for HF snapshots, the folder otherwise */
export const modelLabel = (key: string) => {
  const m = /models--([^_]+?)--(.+)__snapshots__([^_]+)$/.exec(key)
  return m ? `${m[1]}/${m[2]}@${m[3].slice(0, 8)}` : key.split('__').join('/')
}

/** the library entry a launcher serves: a well-formed key and a node folder (default: where the entry's kind goes) */
export function validateModel(m: Partial<LauncherModel> | null | undefined): LauncherModel | null {
  if (m == null || (typeof m === 'object' && !String(m.key ?? '').trim())) return null
  const key = String(m.key).trim()
  try {
    pathOf(key)
  } catch {
    throw new Error(`Model: ${key} is not a library entry key`)
  }
  const dir = String(m.dir ?? '').trim().replace(/(.)\/+$/, '$1') || nodeDirFor(key)
  if (!DIR_RE.test(dir) || dir.split('/').includes('..') || dir === '/' || dir === '~/') throw new Error('Model folder must be an absolute path or start with ~/ (letters, digits, . _ - + /)')
  return { key, dir }
}

export class LauncherManager {
  private host: LaunchHost
  private db: FleetDb
  private now: () => number
  private fetch: typeof fetch
  /** ids with a start or stop in flight, so refresh leaves them alone */
  private busy = new Set<string>()
  /** when each one last answered */
  private answered = new Map<string, number>()
  /** copies from the models library; null = no library on this site */
  readonly deployer: ModelDeployer | null
  /** the last model deploy per launcher, and how to cancel one in flight */
  private deploys = new Map<string, ModelDeploy>()
  private cancels = new Map<string, AbortController>()
  /** engine keys (null: this SparkMan can't give launchers one) */
  readonly keys: EngineKeys | null

  constructor(host: LaunchHost, db: FleetDb, opts: { now?: () => number; fetch?: typeof fetch; deployer?: ModelDeployer | null; keys?: EngineKeys | null } = {}) {
    this.host = host
    this.db = db
    this.now = opts.now ?? Date.now
    this.fetch = opts.fetch ?? fetch
    this.deployer = opts.deployer ?? null
    this.keys = opts.keys ?? null
    db.db.exec('CREATE TABLE IF NOT EXISTS launchers (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
    this.backfillLastStarted()
  }

  /** Launchers from before lastStartedAt get it from the activity feed's "Starting <name> on …" lines, once. */
  private backfillLastStarted(): void {
    const q = this.db.db.prepare("SELECT max(ts) AS ts FROM activity WHERE kind = 'deploy' AND text LIKE ? ESCAPE '\\'")
    for (const l of this.all()) {
      if (l.lastStartedAt !== undefined) continue
      const like = `Starting ${l.name.replace(/[\\%_]/g, (c) => `\\${c}`)} on %`
      const row = q.get(like) as { ts: number | null } | undefined
      this.save({ ...l, lastStartedAt: row?.ts ?? null })
    }
  }

  private all(): Stored[] {
    return (this.db.db.prepare('SELECT data FROM launchers ORDER BY id').all() as { data: string }[]).map((r) => JSON.parse(r.data) as Stored)
  }

  private get(id: string): Stored {
    const row = this.db.db.prepare('SELECT data FROM launchers WHERE id = ?').get(id) as { data: string } | undefined
    if (!row) throw new Error('Launcher not found')
    return JSON.parse(row.data) as Stored
  }

  private save(launcher: Stored): void {
    const l = { ...launcher, runs: this.runsOf(launcher) }
    this.db.db.prepare('INSERT OR REPLACE INTO launchers (id, data) VALUES (?, ?)').run(l.id, JSON.stringify(l))
  }

  /** `runs` with the state it is in now: one begins when the scripts start and ends when it is stopped or has failed */
  private runsOf(l: Stored): LauncherRun[] {
    const runs = (l.runs ?? []).filter((r) => r.to === null || r.to > this.now() - RUNS_KEPT_MS)
    const last = runs.at(-1)
    const open = last !== undefined && last.to === null
    if (RUNNING.includes(l.state) === open) return runs
    if (open) return [...runs.slice(0, -1), { ...last, to: this.now() }]
    return [...runs, { nodeIds: l.nodeIds, from: l.startedAt ?? this.now(), to: null }]
  }

  /** When this launcher, or another of its project, ran on a node lately. */
  ownRuns(nodeId: string, id: string): LauncherRun[] {
    const project = this.projectOf(id)
    return this.all()
      .filter((l) => l.id === id || sameProject(l.project, project))
      .flatMap((l) => l.runs ?? [])
      .filter((r) => r.nodeIds.includes(nodeId))
  }

  /** what a launcher belongs to, '' when it doesn't say */
  projectOf(id: string): string {
    return this.all().find((l) => l.id === id)?.project ?? ''
  }

  private set(id: string, patch: Partial<Stored>): Stored {
    const next = { ...this.get(id), ...patch }
    this.save(next)
    this.host.changed('deployments')
    return next
  }

  list(): Launcher[] {
    // launchers saved before capabilities (or these fields) existed have none stored
    return this.all().map(({ misses: _m, runs: _r, ...l }) => ({
      ...l, caps: l.caps ?? [], lastStartedAt: l.lastStartedAt ?? null, archived: l.archived === true, model: l.model ?? null, deploy: this.deploys.get(l.id) ?? null,
      engineKey: l.engineKey === true, engineKeySet: this.keys?.has(l.id) ?? false,
    }))
  }

  /** launchers holding their nodes: everything but idle */
  active(): Launcher[] {
    return this.list().filter((l) => l.state !== 'idle')
  }

  /** the active launcher a node belongs to */
  holding(nodeId: string): Launcher | undefined {
    return this.active().find((l) => l.nodeIds.includes(nodeId))
  }

  private known = (id: string) => this.host.nodes().some((n) => n.id === id)

  /** the launcher's engine key, when it uses one and has one */
  engineKeyOf(l: { id: string; engineKey?: boolean }): string | null {
    return l.engineKey && this.keys ? this.keys.read(l.id) : null
  }

  /** what a request to the launcher's own server carries: its engine key when it has one */
  engineAuth(l: { id: string; engineKey?: boolean }): Record<string, string> {
    const key = this.engineKeyOf(l)
    return key ? { authorization: `Bearer ${key}` } : {}
  }

  create(input: Partial<LauncherInput>): Launcher {
    const v = validateLauncher(input, this.known)
    if (this.all().some((l) => l.name === v.name)) throw new Error(`A launcher named ${v.name} exists`)
    const l: Stored = { ...v, id: `ln-${this.now().toString(36)}-${randomBytes(3).toString('hex')}`, state: 'idle', detail: null, startedAt: null, models: [], engine: 'Script', contextLength: 0, misses: 0, lastStartedAt: null, archived: false }
    this.save(l)
    this.host.activity(`Added launcher ${l.name} (${l.nodeIds.join(' + ')})`, l.nodeIds[0])
    this.host.changed('deployments')
    return this.list().find((x) => x.id === l.id)!
  }

  update(id: string, input: Partial<LauncherInput>): Launcher {
    const cur = this.get(id)
    // what a client that doesn't know these leaves out stays as it is
    const v = validateLauncher({ title: cur.title, build: cur.build, version: cur.version, maker: cur.maker, ...input }, this.known)
    if (this.all().some((l) => l.id !== id && l.name === v.name)) throw new Error(`A launcher named ${v.name} exists`)
    // while it runs, only what describes the model may change; how it starts and stops is fixed
    const running = cur.state !== 'idle' && cur.state !== 'failed'
    if (running && LOCKED.some((k) => JSON.stringify(v[k]) !== JSON.stringify(cur[k]))) throw new Error(`Stop ${cur.name} before changing its nodes, folder, scripts, port, root setting or model`)
    // a failed start belongs to the old nodes and scripts: once those change there is nothing left to follow
    const moved = cur.state === 'failed' && LOCKED.some((k) => JSON.stringify(v[k]) !== JSON.stringify(cur[k]))
    this.save({ ...cur, ...v, ...(moved ? { state: 'idle' as const, detail: null, startedAt: null, models: [] } : {}) })
    if (moved) this.host.changed('nodes')
    // a launcher that no longer uses a key has none: nothing is left to send it by mistake
    if (cur.engineKey && !v.engineKey) this.dropKey(cur)
    this.host.changed('deployments')
    return this.list().find((x) => x.id === id)!
  }

  /**
   * A new engine key, taken up at the next start. Only while stopped: a running engine keeps the key it started
   * with, so SparkMan and the gateway would be locked out of it until a restart.
   */
  rotateKey(id: string): Launcher {
    const l = this.get(id)
    if (!l.engineKey) throw new Error(`${l.name} doesn't use an engine key; turn it on first`)
    if (l.state !== 'idle' && l.state !== 'failed') throw new Error(`Stop ${l.name} before rotating its engine key (the running engine keeps the old one)`)
    if (!this.keys) throw new Error('Engine keys are not set up on this SparkMan')
    this.keys.rotate(id)
    this.host.activity(`New engine key for ${l.name}; it takes effect at the next start`, l.nodeIds[0])
    this.host.changed('deployments')
    return this.list().find((x) => x.id === id)!
  }

  /** forget the launcher's key here and, best effort, on its head */
  private dropKey(l: Stored): void {
    this.keys?.remove(l.id)
    void this.host.sh(l.nodeIds[0], `rm -f ${KEYS}/${shq(`${l.id}.key`)}`, { timeoutMs: 15_000 }).catch(() => {})
  }

  /** Move it into (or out of) the Archived section. Only idle or failed launchers are archived. */
  archive(id: string, archived: boolean): Launcher {
    const l = this.get(id)
    if (archived && l.state !== 'idle' && l.state !== 'failed') throw new Error(`Stop ${l.name} before archiving it`)
    this.set(id, { archived })
    this.host.activity(`${archived ? 'Archived' : 'Unarchived'} launcher ${l.name}`, l.nodeIds[0])
    return this.list().find((x) => x.id === id)!
  }

  remove(id: string): void {
    const cur = this.get(id)
    if (cur.state !== 'idle' && cur.state !== 'failed') throw new Error(`Stop ${cur.name} before deleting it`)
    this.db.db.prepare('DELETE FROM launchers WHERE id = ?').run(id)
    if (cur.engineKey || this.keys?.has(id)) this.dropKey(cur)
    this.host.activity(`Removed launcher ${cur.name}`, cur.nodeIds[0])
    this.host.changed('deployments')
  }

  /**
   * Run start.sh detached on the head. `others` = nodes held by other deployments, which a start may not take.
   * Returns once the script is running; refresh() follows it to serving.
   */
  async start(id: string, others: Map<string, string>): Promise<Launcher> {
    const l = this.get(id)
    if (this.busy.has(id)) throw new Error(`${l.name} is already starting or stopping`)
    if (l.state !== 'idle' && l.state !== 'failed') throw new Error(`${l.name} is ${l.state}`)
    this.checkNodes(l, others)
    if (l.model) {
      if (!this.deployer) throw new Error(`${l.name} serves a library model, but this SparkMan has no models library configured`)
      this.beginDeploy(l, true)
      return this.list().find((x) => x.id === id)!
    }
    return this.runStart(l)
  }

  /** Copy and check the launcher's model on its nodes without starting it (and repair files that fail the check). */
  deployModel(id: string, others: Map<string, string>): Launcher {
    const l = this.get(id)
    if (!l.model) throw new Error(`${l.name} has no library model`)
    if (!this.deployer) throw new Error('This SparkMan has no models library configured')
    if (this.busy.has(id)) throw new Error(`${l.name} is already starting or stopping`)
    if (l.state !== 'idle' && l.state !== 'failed') throw new Error(`Stop ${l.name} before copying its model to its nodes`)
    this.checkNodes(l, others)
    this.beginDeploy(l, false)
    return this.list().find((x) => x.id === id)!
  }

  /** the nodes must be up, not drained, and not held by anything else (a copy never lands on a host in use) */
  private checkNodes(l: Stored, others: Map<string, string>): void {
    const nodes = this.host.nodes()
    for (const nid of l.nodeIds) {
      const n = nodes.find((x) => x.id === nid)
      if (!n) throw new Error(`Unknown node ${nid}`)
      if (n.status !== 'online' && n.status !== 'degraded') throw new Error(`${nid} is ${n.status}`)
      if (n.drained) throw new Error(`${nid} is drained`)
      const held = others.get(nid)
      if (held) throw new Error(`${nid} is serving ${held}; stop it first`)
      const other = this.holding(nid)
      if (other && other.id !== l.id) throw new Error(`${nid} is held by ${other.name}`)
    }
  }

  /** deploying holds the nodes like a start; the copy and check run in the background, then (for a start) start.sh */
  private beginDeploy(l: Stored, thenStart: boolean): void {
    const model = l.model!
    const ctl = new AbortController()
    this.busy.add(l.id)
    this.cancels.set(l.id, ctl)
    this.deploys.delete(l.id)
    this.set(l.id, { state: 'deploying', detail: null, ...(thenStart ? { lastStartedAt: this.now() } : {}), models: [], misses: 0 })
    this.host.activity(`${thenStart ? `Starting ${l.name}` : `Copying the model of ${l.name} to its nodes`}: copy and check ${modelLabel(model.key)} on ${l.nodeIds.join(' + ')}`, l.nodeIds[0])
    this.host.changed('nodes')
    const nodes = this.host.nodes()
    const targets = l.nodeIds.map((id) => ({ id, ip: nodes.find((n) => n.id === id)?.ip ?? '' }))
    void (async () => {
      try {
        await this.deployer!.deploy({
          key: model.key, dir: model.dir, nodes: targets, repair: !thenStart, signal: ctl.signal,
          onProgress: (p) => {
            this.deploys.set(l.id, p)
            this.host.changed('deployments')
          },
        })
        this.host.activity(`${l.name}: model verified on ${l.nodeIds.join(' + ')}`, l.nodeIds[0])
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        const cancelled = ctl.signal.aborted
        this.busy.delete(l.id)
        this.cancels.delete(l.id)
        this.set(l.id, { state: cancelled ? 'idle' : 'failed', detail: cancelled ? 'Model copy cancelled' : msg, startedAt: null })
        this.host.activity(`${l.name}: ${cancelled ? 'model copy cancelled' : `not started: ${msg}`}`, l.nodeIds[0])
        this.host.changed('nodes')
        return
      }
      this.busy.delete(l.id)
      this.cancels.delete(l.id)
      if (!thenStart) {
        this.set(l.id, { state: 'idle', detail: null, startedAt: null })
        this.host.changed('nodes')
        return
      }
      try {
        await this.runStart(this.get(l.id))
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        this.set(l.id, { state: 'failed', detail: msg, startedAt: null })
        this.host.activity(`${l.name} failed to start: ${msg}`, l.nodeIds[0])
        this.host.changed('nodes')
      }
    })()
  }

  private async runStart(l: Stored): Promise<Launcher> {
    const id = l.id
    const head = l.nodeIds[0]
    if (l.engineKey && !this.keys) throw new Error(`${l.name} uses an engine key, but engine keys are not set up on this SparkMan`)
    // the key travels in this script, on SSH stdin: never on a command line, in the run log or in an error
    const key = l.engineKey ? this.keys!.ensure(id) : null
    const keyFile = `${KEYS}/${shq(`${id}.key`)}`
    const script = `set -e
R=${RUN}; mkdir -p "$R"; D=${dirArg(l.dir)}
[ -d "$D" ] || { echo "no folder $D"; exit 3; }
[ -f "$D"/${shq(l.startScript)} ] || { echo "no ${l.startScript} in $D"; exit 3; }
${l.sudo ? `sudo -n true 2>/dev/null || { echo "$(id -un) can't sudo without a password on $(hostname -s)"; exit 3; }` : ''}
if [ -s "$R/${l.id}.pid" ] && kill -0 -- -"$(cat "$R/${l.id}.pid")" 2>/dev/null; then echo running; exit 0; fi
rm -f "$R/${l.id}.exit"
${l.model ? `export SPARKMAN_MODEL_DIR=${dirArg(l.model.dir)} SPARKMAN_MODEL_KEY=${shq(l.model.key)}` : ''}
${key ? `if ! ( umask 077; mkdir -p ${KEYS} && chmod 700 ${KEYS} && rm -f ${keyFile} && cat > ${keyFile} ) 2>/dev/null <<'SPARKMAN_ENGINE_KEY'
${key}
SPARKMAN_ENGINE_KEY
then
  # usually Docker: for a mounted file that isn't there it makes a folder, and that and the ones above it belong to root
  P=${keyFile}; [ -d "$P" ] || P=${KEYS}
  echo "can't write the engine key on $(hostname -s): $P belongs to $(stat -c %U "$P" 2>/dev/null || echo nobody). Docker makes such a folder when a container mounts a key file that isn't there. Move it away and start again"
  exit 3
fi
export SPARKMAN_ENGINE_KEY_FILE=${keyFile}` : ''}
echo "=== $(date -u +%FT%TZ) SparkMan: start ${l.startScript} in $D" > "$R/${l.id}.log"
setsid bash -c 'cd "$1" && ${l.sudo ? `sudo -n -H ${key ? 'env SPARKMAN_ENGINE_KEY_FILE="$SPARKMAN_ENGINE_KEY_FILE" ' : ''}` : ''}bash "./$2"; echo $? > "$3.exit"' _ "$D" ${shq(l.startScript)} "$R/${l.id}" >>"$R/${l.id}.log" 2>&1 </dev/null &
echo $! > "$R/${l.id}.pid"
echo started`
    this.busy.add(id)
    try {
      const r = await this.host.sh(head, 'bash -s', { input: script, timeoutMs: 30_000 })
      if (r.code !== 0) throw new Error(r.stdout.trim() || `start failed on ${head} (exit ${r.code})`)
    } finally {
      this.busy.delete(id)
    }
    this.host.activity(`Starting ${l.name} on ${l.nodeIds.join(' + ')}`, head)
    this.set(id, { state: 'starting', detail: null, startedAt: this.now(), lastStartedAt: this.now(), models: [], misses: 0 })
    this.host.changed('nodes')
    return this.list().find((x) => x.id === id)!
  }

  /**
   * Run stop.sh (up to 15 min), then end whatever is left of the start script's process group.
   * Resolves when the stop has been handed off; refresh() and the stop itself finish the state.
   */
  async stop(id: string): Promise<void> {
    const l = this.get(id)
    const deploying = this.cancels.get(id)
    if (deploying) {
      // nothing runs on the head yet: stopping a deploy ends the copy or check, and leaves what was copied for next time
      deploying.abort()
      return
    }
    if (this.busy.has(id)) throw new Error(`${l.name} is already starting or stopping`)
    if (l.state === 'idle') return
    this.busy.add(id)
    this.set(id, { state: 'stopping', detail: null })
    this.host.activity(`Stopping ${l.name}`, l.nodeIds[0])
    void this.runStop(l).finally(() => this.busy.delete(id))
  }

  private async runStop(l: Stored): Promise<void> {
    const script = `R=${RUN}; D=${dirArg(l.dir)}; rc=0
${l.stopScript ? `echo "=== $(date -u +%FT%TZ) SparkMan: stop ${l.stopScript}" >> "$R/${l.id}.log"
( cd "$D" && ${l.sudo ? 'sudo -n -H ' : ''}timeout ${STOP_TIMEOUT_S} bash ./${shq(l.stopScript)} ) >>"$R/${l.id}.log" 2>&1 </dev/null; rc=$?` : ''}
if [ -s "$R/${l.id}.pid" ]; then
  g=$(cat "$R/${l.id}.pid")
  kill -TERM -- -"$g" 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 -- -"$g" 2>/dev/null || break; sleep 1; done
  kill -KILL -- -"$g" 2>/dev/null
fi
rm -f "$R/${l.id}.pid" "$R/${l.id}.exit"
echo "=== $(date -u +%FT%TZ) SparkMan: stopped (stop script exit $rc)" >> "$R/${l.id}.log" 2>/dev/null
echo "$rc"`
    const head = l.nodeIds[0]
    let detail: string | null = null
    try {
      const r = await this.host.sh(head, 'bash -s', { input: script, timeoutMs: (STOP_TIMEOUT_S + 60) * 1000 })
      const rc = Number(r.stdout.trim().split('\n').pop())
      if (r.code !== 0) detail = `Stop couldn't run on ${head} (exit ${r.code})`
      else if (rc) detail = `${l.stopScript} exited ${rc}`
    } catch (e) {
      detail = `Stop failed on ${head}: ${e instanceof Error ? e.message : String(e)}`
    }
    this.set(l.id, { state: 'idle', detail, startedAt: null, models: [], misses: 0 })
    this.host.activity(detail ? `Stopped ${l.name}: ${detail}` : `Stopped ${l.name}`, head)
    this.host.changed('nodes')
  }

  /** the last lines of the launcher's output on the head */
  async log(id: string): Promise<string> {
    const l = this.get(id)
    const r = await this.host.sh(l.nodeIds[0], `tail -n ${LOG_LINES} "$HOME"/.cache/sparkman/launch/${l.id}.log 2>/dev/null`, { timeoutMs: 15_000 })
    // a start script may echo its own flags, key and all
    return cleanLog(this.keys ? this.keys.redact(l.id, r.stdout) : r.stdout)
  }

  private async getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
    const res = await this.fetch(url, { headers, signal: AbortSignal.timeout(PROBE_MS) })
    if (!res.ok) throw new Error(`${res.status}`)
    return res.json()
  }

  /** What the port serves, and its context window from wherever the engine reports it. */
  private async models(ip: string, port: number, auth: Record<string, string>): Promise<{ ids: string[]; engine: Engine; contextLength: number } | null> {
    const base = `http://${ip}:${port}`
    const j = (await this.getJson(`${base}/v1/models`, auth).catch(() => null)) as { data?: { id: string; owned_by?: string; max_model_len?: number }[] } | null
    if (!j || !Array.isArray(j.data)) return null
    const engine = engineOf(j.data[0]?.owned_by)
    // vLLM: max_model_len; TensorFold: /health; llama.cpp: /props; SGLang: /get_model_info
    let ctx = j.data[0]?.max_model_len ?? 0
    if (!ctx) {
      const probes: [string, (v: Record<string, unknown>) => unknown][] = [
        ['/health', (v) => v.context_length],
        ['/props', (v) => (v.default_generation_settings as Record<string, unknown> | undefined)?.n_ctx ?? v.n_ctx],
        ['/get_model_info', (v) => v.context_length ?? v.max_total_num_tokens],
      ]
      for (const [path, pick] of probes) {
        const v = (await this.getJson(`${base}${path}`, auth).catch(() => null)) as Record<string, unknown> | null
        const n = v ? Number(pick(v)) : NaN
        if (Number.isFinite(n) && n > 0) {
          ctx = n
          break
        }
      }
    }
    return { ids: j.data.map((m) => m.id), engine, contextLength: ctx }
  }

  /** Whether a node ended it for lack of memory: since it last answered, or since its start. */
  private memoryStop(l: Stored): string | null {
    // the engine may still answer for a moment after it was told to end
    const since = l.state === 'starting' ? (l.startedAt ?? this.now() - LOOK_BACK_MS) : (this.answered.get(l.id) ?? this.now() - LOOK_BACK_MS) - 30_000
    return this.host.memoryStop?.(l.nodeIds, Math.max(since, l.startedAt ?? 0)) ?? null
  }

  /** Follow every launcher: is the start script alive, did it exit, does the port answer. */
  async refresh(): Promise<void> {
    const nodes = this.host.nodes()
    await Promise.all(this.all().map(async (l) => {
      if (this.busy.has(l.id) || l.state === 'stopping') return
      if (l.state === 'deploying') {
        // a deploy only lives in this process: after a restart there is nothing left to follow
        this.save({ ...l, state: 'idle', detail: 'Model copy interrupted (SparkMan restarted); start again to finish it', startedAt: null })
        this.host.changed('nodes')
        return
      }
      const head = nodes.find((n) => n.id === l.nodeIds[0])
      if (!head || (head.status !== 'online' && head.status !== 'degraded')) return
      const r = await this.host.sh(head.id, `R=${RUN}; a=0; g=$(cat "$R/${l.id}.pid" 2>/dev/null); [ -n "$g" ] && kill -0 -- -"$g" 2>/dev/null && a=1; echo "$a $([ -n "$g" ] && echo p || echo -) $(cat "$R/${l.id}.exit" 2>/dev/null)"`, { timeoutMs: 15_000 }).catch(() => null)
      if (!r || r.code !== 0) return
      const [aliveS, pidS, exitS] = r.stdout.trim().split(/\s+/)
      const alive = aliveS === '1'
      const hasPid = pidS === 'p'
      const exit = exitS === undefined || exitS === '' ? null : Number(exitS)
      // idle means SparkMan didn't start it, and failed means its start script is gone: only a live process group
      // (SparkMan restarted mid-run, or a slow load that outlived the timeout) brings either back. Anything else
      // answering on the port isn't this launcher's server.
      if ((l.state === 'idle' || l.state === 'failed') && !alive) return
      // another launcher already serving from this head and port owns what answers there
      const taken = this.all().some((o) => o.id !== l.id && o.state === 'serving' && o.nodeIds[0] === head.id && o.port === l.port)
      const up = taken ? null : await this.models(head.ip, l.port, this.engineAuth(l))
      const patch: Partial<Stored> = {}
      if (up) {
        this.answered.set(l.id, this.now())
        Object.assign(patch, { state: 'serving', detail: null, models: up.ids, engine: up.engine, contextLength: up.contextLength || l.contextWindow || 0, misses: 0 })
        if (l.state !== 'serving') this.host.activity(`${l.name} is serving ${up.ids.join(', ')}`, head.id)
      } else if (l.state === 'serving' || l.state === 'down') {
        const misses = l.misses + 1
        patch.misses = misses
        if (misses >= MISSES_DOWN && l.state !== 'down') {
          Object.assign(patch, { state: 'down', detail: this.memoryStop(l) ?? (alive ? `Not answering on :${l.port}` : exit ? `${l.startScript} exited ${exit}` : `Stopped answering on :${l.port}`) })
          this.host.activity(`${l.name} went down: ${patch.detail}`, head.id)
        } else if (l.state === 'down' && misses <= MISSES_LOOKED_UP) {
          const why = this.memoryStop(l)
          if (why && why !== l.detail) {
            Object.assign(patch, { detail: why })
            this.host.activity(`Why ${l.name} went down: ${why}`, head.id)
          }
        }
      } else if (!alive && exit !== null && exit !== 0) {
        Object.assign(patch, { state: 'failed', detail: this.memoryStop(l) ?? `${l.startScript} exited ${exit}`, models: [] })
        this.host.activity(`${l.name} failed: ${patch.detail}`, head.id)
      } else if (!alive && !hasPid && l.state !== 'failed') {
        // its run files are gone (head reinstalled, cache wiped): nothing left to follow
        Object.assign(patch, { state: 'idle', detail: 'Lost track of the start script on the head', startedAt: null, models: [] })
      } else if (l.state === 'starting' && l.startedAt && this.now() - l.startedAt > LOAD_TIMEOUT_MS) {
        Object.assign(patch, { state: 'failed', detail: this.memoryStop(l) ?? `No answer on :${l.port} after ${LOAD_TIMEOUT_MS / 60_000} min` })
        this.host.activity(`${l.name} failed: ${patch.detail}`, head.id)
      } else if (l.state === 'idle' && alive) {
        Object.assign(patch, { state: 'starting', startedAt: l.startedAt ?? this.now() })
      }
      if (Object.keys(patch).length && Object.entries(patch).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(l[k as keyof Stored]))) {
        this.save({ ...l, ...patch })
        if (patch.state && patch.state !== l.state) this.host.changed('nodes')
      }
    }))
  }
}
