import type { StorageDrive, StorageHost, StoragePool, StorageState } from '../../src/api/types.ts'
import type { FleetDb } from './db.ts'
import { nfsPing } from './nfs.ts'
import { createSshRunner, type SshResult } from './ssh.ts'
import { healthCommand, parseHealth, parsePools, POOLS_COMMAND, type PoolReading, type SmartReading } from './zfs.ts'

/** A host whose ZFS pools the Storage page shows: the site config's `storage`. */
export interface StorageConfig {
  id: string
  name?: string
  /** ssh destination, user@host */
  host: string
  /** default: the fleet's sshKeyPath */
  sshKeyPath?: string
  /** the pools to watch, so one that is gone is noticed; every pool it has when left out */
  pools?: string[]
  /** also check that its NFS server answers this host */
  nfs?: boolean
}

/** Runs a shell script there. */
export interface StorageShell {
  run(script: string, timeoutMs: number): Promise<SshResult>
  close(): void
}

export type StorageRule = 'rule-pool-state' | 'rule-drive-errors' | 'rule-drive-temp' | 'rule-pool-space' | 'rule-storage-down'

export interface StorageWatcher {
  incident(ruleId: StorageRule, key: string, title: string, detail: string | null): void
  limit(ruleId: StorageRule, key: string): number
  changed(): void
}

const POLL_MS = 30_000
/** drives' own health: an SSD can take over a second to answer, and temperatures move slowly */
const HEALTH_MS = 10 * 60_000

interface HostRuntime {
  cfg: StorageConfig
  name: string
  shell: StorageShell
  pools: PoolReading[]
  readAt: number | null
  error: string | null
  nfs: StorageHost['nfs']
  /** since when it, or its NFS server, hasn't answered */
  silentSince: number | null
  /** pool → since when it hasn't been healthy */
  unwellSince: Map<string, number>
  health: Map<string, SmartReading>
  healthAt: number
  healthError: string | null
  busy: boolean
  readingHealth: boolean
  everReached: boolean
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** user@host over ssh. The script goes in on stdin, so it runs in `sh` whatever the account's own shell is. */
function sshShell(cfg: StorageConfig, defaultKey: string): StorageShell {
  const [user, ip] = cfg.host.split('@')
  const ssh = createSshRunner(user, cfg.sshKeyPath ?? defaultKey)
  return { run: (input, timeoutMs) => ssh.run({ id: cfg.id, ip }, 'sh -s', { input, timeoutMs }), close: () => ssh.close() }
}

/** Reads the storage hosts, never writes to them, and reports what the storage alerts watch. */
export class StorageManager {
  private readonly hosts: HostRuntime[]
  private readonly watcher: StorageWatcher
  private readonly db: Pick<FleetDb, 'get' | 'set'>
  private readonly now: () => number
  private readonly ping: (host: string) => Promise<number>
  private timer: ReturnType<typeof setInterval> | null = null
  /** alerts raised, by key: a drive that was taken out must still close its own. `smart`: raised by what SMART said. */
  private raised: Record<string, { rule: StorageRule; title: string; smart?: boolean }>

  constructor(watcher: StorageWatcher, configs: StorageConfig[], opts: { db: Pick<FleetDb, 'get' | 'set'>; sshKeyPath?: string; now?: () => number; shell?: (cfg: StorageConfig) => StorageShell; ping?: (host: string) => Promise<number> }) {
    this.watcher = watcher
    this.db = opts.db
    this.now = opts.now ?? Date.now
    this.ping = opts.ping ?? nfsPing
    const shell = opts.shell ?? ((cfg) => sshShell(cfg, opts.sshKeyPath ?? ''))
    this.hosts = configs.map((cfg) => ({
      cfg, name: cfg.name ?? cfg.id, shell: shell(cfg), pools: [], readAt: null, error: null, nfs: null, silentSince: null, unwellSince: new Map(),
      health: new Map(), healthAt: 0, healthError: null, busy: false, readingHealth: false, everReached: this.db.get(`storage:reached:${cfg.id}`) === '1',
    }))
    this.raised = JSON.parse(this.db.get('storage:raised') ?? '{}') as typeof this.raised
  }

  start(): void {
    if (this.timer || !this.hosts.length) return
    // a host that was taken out of the site config takes its alerts with it
    for (const [key, { rule, title }] of Object.entries(this.raised)) if (!this.hosts.some((h) => key.startsWith(`${h.cfg.id}|`))) this.report(rule, key, title, null)
    const poll = () => void this.pollAll().catch((e: unknown) => console.error('storage:', messageOf(e)))
    poll()
    this.timer = setInterval(poll, POLL_MS)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const h of this.hosts) h.shell.close()
  }

  async pollAll(): Promise<void> {
    await Promise.all(this.hosts.map((h) => this.poll(h)))
  }

  private async poll(h: HostRuntime): Promise<void> {
    if (h.busy) return
    h.busy = true
    const [pools, nfs] = await Promise.all([
      this.readPools(h).catch((e: unknown) => messageOf(e)),
      h.cfg.nfs ? this.ping(h.cfg.host.split('@')[1]).then((ms) => ({ ok: true, ms, error: null }), (e: unknown) => ({ ok: false, ms: null, error: messageOf(e) })) : null,
    ])
    const t = this.now()
    h.nfs = nfs
    h.error = typeof pools === 'string' ? pools : null
    if (typeof pools !== 'string') {
      h.pools = pools
      h.readAt = t
      if (!h.everReached) {
        h.everReached = true
        this.db.set(`storage:reached:${h.cfg.id}`, '1')
      }
    }
    h.silentSince = h.error !== null || nfs?.ok === false ? (h.silentSince ?? t) : null
    h.busy = false
    this.evaluate(h)
    this.watcher.changed()
    if (h.error === null && t - h.healthAt >= HEALTH_MS) await this.readHealth(h)
  }

  private async readPools(h: HostRuntime): Promise<PoolReading[]> {
    const r = await h.shell.run(POOLS_COMMAND, 40_000)
    if (r.code !== 0) throw new Error(whyFailed(r))
    const found = parsePools(r.stdout, this.now())
    if (!h.cfg.pools) return found
    return h.cfg.pools.map((name) => found.find((p) => p.name === name) ?? {
      ...(h.pools.find((p) => p.name === name) ?? { name, layout: '', dataErrors: 0, usedBytes: null, freeBytes: null, scan: null, drives: [] }),
      state: 'MISSING', problem: `The host has no pool called ${name}. It may not have been imported when the host started.`,
    })
  }

  private async readHealth(h: HostRuntime): Promise<void> {
    const paths = h.pools.flatMap((p) => p.drives.map((d) => d.path))
    if (h.readingHealth || !paths.length) return
    h.readingHealth = true
    h.healthAt = this.now()
    try {
      const r = await h.shell.run(healthCommand(paths), 120_000)
      const got = parseHealth(r.stdout, r.stderr, this.now())
      for (const [path, reading] of got) {
        const before = h.health.get(path)
        // asleep, or not readable this time: what it said last still tells the most
        h.health.set(path, reading.health || !before ? reading : { ...before, asleep: reading.asleep, error: reading.error })
      }
      // one drive that can't be read is that drive's problem; none of them is the host's
      h.healthError = got.size ? ([...got.values()].every((x) => x.error) ? [...got.values()][0].error : null) : whyFailed(r)
    } catch (e) {
      h.healthError = messageOf(e)
    } finally {
      h.readingHealth = false
    }
    this.evaluate(h)
    this.watcher.changed()
  }

  state(): StorageState {
    return {
      fullPct: this.watcher.limit('rule-pool-space', 'used'),
      hosts: this.hosts.map((h) => ({
        id: h.cfg.id, name: h.name, reachable: h.readAt !== null && h.error === null, everReached: h.everReached, error: h.error, readAt: h.readAt,
        nfs: h.nfs, healthError: h.healthError, pools: h.pools.map((p) => this.pool(h, p)),
      })),
    }
  }

  private pool(h: HostRuntime, p: PoolReading): StoragePool {
    return { ...p, drives: p.drives.map(({ path, ...d }) => this.drive(d, h.health.get(path))) }
  }

  private drive(d: Omit<PoolReading['drives'][number], 'path'>, smart: SmartReading | undefined): StorageDrive {
    const { kind = null } = smart ?? {}
    // one that fell asleep or can't be read any more keeps what it said last, but how warm it was says nothing for long
    const health = smart?.health ? { ...smart.health, tempC: this.now() - smart.health.readAt < 3 * HEALTH_MS ? smart.health.tempC : null } : null
    const e = d.errors
    const bad = [
      ...(e.read + e.write + e.checksum >= this.watcher.limit('rule-drive-errors', 'errors')
        ? [`${[[e.read, 'read'], [e.write, 'write'], [e.checksum, 'checksum']].filter(([n]) => n).map(([n, what]) => `${n} ${what}`).join(', ')} errors`]
        : []),
      ...(health?.passed === false ? ['its SMART check failed'] : []),
      ...(health?.unreadable ? [`it can't read ${health.unreadable} ${health.unreadable === 1 ? 'sector' : 'sectors'}`] : []),
    ]
    return {
      ...d, model: smart?.model ?? d.model, serial: smart?.serial ?? d.serial, kind, health,
      problem: bad.length ? bad.join('; ') : null,
      hot: health?.tempC != null && kind !== null && health.tempC >= this.watcher.limit('rule-drive-temp', kind),
    }
  }

  /**
   * Raise what is wrong now and close what isn't any more. After a restart some of it can't be told yet: an alert that
   * was open then stays until what raised it has been read again.
   */
  private evaluate(h: HostRuntime): void {
    const t = this.now()
    const at = (key: string) => `${h.cfg.id}|${key}`
    /** wrong for long enough; one that is open already was */
    const held = (key: string, since: number | null | undefined, minutes: number) => since != null && (at(key) in this.raised || t - since >= minutes * 60_000)
    const down = h.everReached && held('down', h.silentSince, this.watcher.limit('rule-storage-down', 'hold'))
    const silent = [h.error && `Reading it over SSH fails: ${h.error}`, h.nfs?.error && `Its NFS server doesn't answer: ${h.nfs.error}`].filter(Boolean).join('. ')
    this.report('rule-storage-down', at('down'), `${h.name} not answering`, down ? silent : null)
    // without a new reading, the last one's alerts stay as they are: nothing says they are over
    if (h.error !== null) return
    const seen = new Set([at('down')])
    const report = (rule: StorageRule, key: string, title: string, detail: string | null, smart = false) => {
      seen.add(at(key))
      this.report(rule, at(key), title, detail, smart)
    }
    const smartTried = h.healthAt > 0 && !h.readingHealth
    for (const p of h.pools.map((x) => this.pool(h, x))) {
      const lost = p.drives.filter((d) => !['ONLINE', 'AVAIL', 'INUSE'].includes(d.state)).map((d) => `${d.model} ${d.serial} is ${d.state}`.replace(/\s+/g, ' '))
      // an ONLINE pool ZFS remarks on has drive errors: those have their own alert, with its own limit
      const unwell = p.state !== 'ONLINE' || p.dataErrors > 0
      if (!unwell) h.unwellSince.delete(p.name)
      else if (!h.unwellSince.has(p.name)) h.unwellSince.set(p.name, t)
      report('rule-pool-state', `${p.name}|state`, `${h.name}: pool ${p.name} is not healthy`,
        held(`${p.name}|state`, h.unwellSince.get(p.name), this.watcher.limit('rule-pool-state', 'hold'))
          ? [`${p.state}${p.dataErrors ? `, ${p.dataErrors} files or blocks lost` : ''}`, ...lost, p.problem].filter(Boolean).join('. ')
          : null)
      const used = usedPct(p)
      if (used === null) seen.add(at(`${p.name}|space`))
      else report('rule-pool-space', `${p.name}|space`, `${h.name}: pool ${p.name} is filling up`, used >= this.watcher.limit('rule-pool-space', 'used') ? `${Math.floor(used)}% used` : null)
      // a spare in use is in the pool twice, and so is a drive with two partitions in it: one alert for both
      const drives = new Map<string, StorageDrive[]>()
      for (const d of p.drives) drives.set(d.id, [...(drives.get(d.id) ?? []), d])
      for (const [id, same] of drives) {
        const name = `${h.name}: drive ${same[0].serial || id}`
        const where = (d: StorageDrive) => `${d.model} in ${d.group || p.name}`
        const unread = same.every((d) => d.health === null)
        const [errors, temp] = [`${p.name}|${id}|errors`, `${p.name}|${id}|temp`]
        const bad = same.find((d) => d.problem)
        if (!bad && unread && this.raised[at(errors)]?.smart) seen.add(at(errors))
        else report('rule-drive-errors', errors, `${name} has errors`, bad ? `${where(bad)}: ${bad.problem}` : null, bad?.health != null && (bad.health.passed === false || Boolean(bad.health.unreadable)))
        const hot = same.find((d) => d.hot)
        if (!hot && unread && !smartTried) seen.add(at(temp))
        else report('rule-drive-temp', temp, `${name} is hot`, hot ? `${where(hot)}: ${hot.health!.tempC} °C` : null)
      }
      // which drives a missing pool has isn't known
      if (p.state === 'MISSING') for (const key of Object.keys(this.raised)) if (key.startsWith(at(`${p.name}|`))) seen.add(key)
    }
    // a drive that was replaced takes its alerts with it
    for (const [key, { rule, title }] of Object.entries(this.raised)) if (key.startsWith(at('')) && !seen.has(key)) this.report(rule, key, title, null)
  }

  private report(rule: StorageRule, key: string, title: string, detail: string | null, smart = false): void {
    this.watcher.incident(rule, key, title, detail)
    const before = this.raised[key]
    if (detail === null ? !before : before && Boolean(before.smart) === smart) return
    if (detail === null) delete this.raised[key]
    else this.raised[key] = { rule, title: before?.title ?? title, ...(smart && { smart }) }
    this.db.set('storage:raised', JSON.stringify(this.raised))
  }
}

/** How full a pool is, 0–100, counting what its datasets can use. */
export function usedPct(p: Pick<StoragePool, 'usedBytes' | 'freeBytes'>): number | null {
  return p.usedBytes === null || p.freeBytes === null || p.usedBytes + p.freeBytes === 0 ? null : (100 * p.usedBytes) / (p.usedBytes + p.freeBytes)
}

function whyFailed(r: SshResult): string {
  if (/invalid option '?j/.test(r.stderr)) return 'its ZFS is too old: SparkMan needs OpenZFS 2.3 or newer (zpool status -j)'
  if (r.code === 124) return 'no answer in time'
  // ssh and zpool say what went wrong last
  return r.stderr.trim().split('\n').at(-1)?.trim() || `the command ended with exit code ${r.code}`
}
