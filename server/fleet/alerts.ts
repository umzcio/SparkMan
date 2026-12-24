import type { AlertLimit, AlertRule, Incident, IncidentSeverity, LogIncidentBand, LogLine, NodeLiveStats, NodeStatus, RdmaError } from '../../src/api/types.ts'
import { formatLimit, limitProblem } from '../../src/lib/alert-limits.ts'
import type { FleetDb } from './db.ts'
import { describeErrors, RoceErrors, type RoceReading } from './roce.ts'
import type { RawSample } from './sample.ts'

/** What the engine sees of a node each tick. */
export interface NodeState {
  id: string
  status: NodeStatus
  live: NodeLiveStats | null
  sample: RawSample | null
}

type LimitDef = Omit<AlertLimit, 'value'>
/** a rule's limits as set, by key, each in its own unit */
type Limits = Record<string, number>

interface RuleDef extends Omit<AlertRule, 'enabled' | 'limits'> {
  defaultEnabled: boolean
  /** one called `hold` is how long the condition must last before an incident opens */
  limits: LimitDef[]
  /** per-node check: a detail string while the condition holds, null otherwise */
  check?: (n: NodeState, ctx: RuleContext, limits: Limits) => string | null
  title: (nodeId: string) => string
}

interface RuleContext {
  /** ConnectX-7 netdevs seen up on this node since SparkMan started */
  everUp: Set<string>
  /** RDMA errors of a kind on this node's ports that reach the rule's `errors` within its `window` */
  rdma(kind: RdmaError['kind'], limits: Limits): RdmaError[]
}

const hold = (value: number, unit: 's' | 'min', min = 0, max = unit === 's' ? 3600 : 60): LimitDef => ({ key: 'hold', label: 'For at least', unit, default: value, min, max, step: unit === 's' ? 1 : 0.5 })

/** RDMA errors on one port over the last few minutes; there is no hold, the window is it */
const rdmaRule = (kind: RdmaError['kind'], errors: number): Pick<RuleDef, 'limits' | 'check'> => ({
  limits: [
    { key: 'errors', label: 'On one port, at least', unit: 'errors', default: errors, min: 1, max: 1_000_000, step: 1 },
    { key: 'window', label: 'Within', unit: 'min', default: 10, min: 1, max: 60, step: 1 },
  ],
  check: (_n, ctx, l) => {
    const list = ctx.rdma(kind, l)
    return list.length ? `${describeErrors(list)} in ${l.window} min` : null
  },
})

export const RULES: RuleDef[] = [
  {
    id: 'rule-offline', name: 'Node offline', condition: 'offline (no telemetry for 10 s) for {hold}, except during a requested reboot', severity: 'critical', defaultEnabled: true, limits: [hold(60, 's')],
    check: (n) => (n.status === 'offline' ? 'No telemetry over SSH' : null),
    title: (id) => `${id} offline`,
  },
  {
    id: 'rule-gpu-temp', name: 'GPU temperature high', condition: 'gpu_temp ≥ {temp} for {hold}', severity: 'warning', defaultEnabled: true,
    limits: [{ key: 'temp', label: 'GPU at or above', unit: '°C', default: 85, min: 50, max: 105, step: 1 }, hold(2, 'min')],
    note: 'A node also shows as degraded from this temperature on.',
    check: (n, _ctx, l) => (n.live && n.live.gpuTempC >= l.temp ? `GPU ${Math.round(n.live.gpuTempC)} °C` : null),
    title: (id) => `${id} GPU running hot`,
  },
  {
    id: 'rule-throttle', name: 'GPU clocks throttled', condition: 'thermal or hardware slowdown for {hold}', severity: 'warning', defaultEnabled: true, limits: [hold(2, 'min')],
    check: (n) => (n.live?.throttling ? `Clocks throttled at GPU ${Math.round(n.live.gpuTempC)} °C` : null),
    title: (id) => `${id} thermal throttling`,
  },
  {
    id: 'rule-xid', name: 'GPU Xid error', condition: 'kernel log matches NVRM: Xid (clears after {quiet} without one)', severity: 'critical', defaultEnabled: true,
    limits: [{ key: 'quiet', label: 'Clears after', unit: 'min', default: 30, min: 1, max: 1440, step: 1 }],
    title: (id) => `${id} GPU Xid error`,
  },
  {
    id: 'rule-cx7', name: 'ConnectX-7 link down', condition: 'a QSFP link that was up goes down for {hold}', severity: 'critical', defaultEnabled: true, limits: [hold(30, 's')],
    check: (n, ctx) => {
      const links = n.sample?.links
      if (!links || n.status === 'offline' || n.status === 'rebooting') return null
      const down = [...ctx.everUp].filter((i) => links[i] !== undefined && links[i] !== 'up')
      return down.length ? `${down.join(', ')} down` : null
    },
    title: (id) => `${id} ConnectX-7 link down`,
  },
  {
    id: 'rule-roce-loss', name: 'RoCE packet loss', condition: 'RDMA loss counters of a ConnectX-7 port rise by {errors} or more within {window}', severity: 'warning', defaultEnabled: true, ...rdmaRule('loss', 10),
    note: 'Sequence errors, skipped ACKs, ACK timeouts, bad checksums and transfers that gave up, read every 30 s. They point at a cable, a transceiver or a switch port.',
    title: (id) => `${id} losing RDMA packets`,
  },
  {
    id: 'rule-roce-pressure', name: 'RoCE receiver not ready', condition: 'RDMA receiver-not-ready counters of a ConnectX-7 port rise by {errors} or more within {window}', severity: 'warning', defaultEnabled: true, ...rdmaRule('pressure', 100),
    note: 'Messages that arrived before a buffer was posted for them, and the sender’s retries, read every 30 s. They point at the software on the receiving node, not at the cable.',
    title: (id) => `${id} RDMA receiver not ready`,
  },
  {
    id: 'rule-disk', name: 'Disk almost full', condition: 'disk_used ≥ {used} for {hold}', severity: 'warning', defaultEnabled: true,
    limits: [{ key: 'used', label: 'Root disk used', unit: '%', default: 90, min: 50, max: 99, step: 1 }, hold(60, 's')],
    check: (n, _ctx, l) => (n.live && n.live.diskUsedPct >= l.used ? `Root disk ${Math.round(n.live.diskUsedPct)}% used` : null),
    title: (id) => `${id} disk almost full`,
  },
  {
    id: 'rule-memory', name: 'Unified memory exhausted', condition: 'MemAvailable < {free} for {hold}', severity: 'warning', defaultEnabled: true,
    limits: [{ key: 'free', label: 'Available memory below', unit: 'GB', default: 2, min: 0.1, max: 64, step: 0.1 }, hold(5, 'min')],
    check: (n, _ctx, l) => {
      const m = n.sample?.mem
      if (!m?.MemAvailable || n.status === 'offline') return null
      const availGB = (m.MemAvailable * 1024) / 1e9
      return availGB < l.free ? `${availGB.toFixed(1)} GB available` : null
    },
    title: (id) => `${id} out of unified memory`,
  },
  {
    id: 'rule-nvme-temp', name: 'NVMe temperature high', condition: 'nvme ≥ {temp} for {hold}', severity: 'warning', defaultEnabled: true,
    limits: [{ key: 'temp', label: 'NVMe at or above', unit: '°C', default: 75, min: 40, max: 100, step: 1 }, hold(5, 'min')],
    check: (n, _ctx, l) => {
      const t = n.sample?.hwmon.nvme ?? []
      const c = t.length ? Math.max(...t) / 1000 : 0
      return c >= l.temp ? `NVMe ${Math.round(c)} °C` : null
    },
    title: (id) => `${id} NVMe running hot`,
  },
  // fleet-level: the cooling loop reports these (CoolingManager), reading their limits through limit()
  {
    id: 'rule-cooling-link', name: 'Cooling controller offline', condition: 'no report from the fan Pico for {hold}', severity: 'critical', defaultEnabled: true, limits: [hold(30, 's', 5, 600)],
    note: 'Only the alert waits this long: the Pico runs every fan at 100% by itself once it has heard nothing for 10 s.',
    title: () => 'Cooling controller offline',
  },
  {
    id: 'rule-fan-stall', name: 'Fan stalled', condition: 'a fan driven at ≥ {duty} reads ~0 RPM for {hold}', severity: 'critical', defaultEnabled: true,
    limits: [{ key: 'duty', label: 'Driven at or above', unit: '%', default: 20, min: 10, max: 90, step: 1 }, hold(15, 's', 10, 300)],
    note: 'The Stalled badge on the Cooling page follows these too. A stopped fan takes 6 to 8 s to spin up, so the shortest time is 10 s.',
    title: (id) => `${id} stalled`,
  },
  {
    id: 'rule-rack-probe', name: 'Rack probe lost', condition: 'the rack-air probe, once seen, gives no reading for {hold}', severity: 'warning', defaultEnabled: true, limits: [hold(10, 's', 10)],
    note: 'Only the alert waits this long: in temp mode the rack fan goes to 100% after 10 s without a reading.',
    title: () => 'Rack probe lost',
  },
  // fleet-level: the network page's switch poller reports these (NetworkManager)
  {
    id: 'rule-switch-down', name: 'Switch unreachable', condition: 'a switch misses {polls} in a row (one every 15 s)', severity: 'critical', defaultEnabled: true,
    limits: [{ key: 'polls', label: 'Missed in a row', unit: 'polls', default: 2, min: 1, max: 40, step: 1 }],
    title: (id) => `${id} unreachable`,
  },
  {
    id: 'rule-switch-port', name: 'Node link below speed', condition: "a node's switch port runs below its expected speed for {hold}", severity: 'warning', defaultEnabled: true, limits: [hold(60, 's')],
    title: (id) => `${id} link slow`,
  },
  // fleet-level: the storage page's poller reports these (StorageManager)
  {
    id: 'rule-storage-down', name: 'Storage not answering', condition: 'a storage host gives no answer over SSH or NFS for {hold}', severity: 'critical', defaultEnabled: true, limits: [hold(3, 'min')],
    title: (id) => `${id} not answering`,
  },
  {
    id: 'rule-pool-state', name: 'Storage pool not healthy', condition: 'a pool is not ONLINE, has lost data or is missing for {hold}', severity: 'critical', defaultEnabled: true, limits: [hold(1, 'min')],
    title: (id) => `${id}: pool is not healthy`,
  },
  {
    id: 'rule-drive-errors', name: 'Storage drive errors', condition: 'a pool drive counts {errors} or more (read, write, checksum), can’t read sectors, or fails its SMART check', severity: 'warning', defaultEnabled: true,
    limits: [{ key: 'errors', label: 'On one drive, at least', unit: 'errors', default: 1, min: 1, max: 1_000_000, step: 1 }],
    note: 'ZFS keeps counting until `zpool clear` or a restart of the storage host, so the alert stays open until then.',
    title: (id) => `${id}: drive has errors`,
  },
  {
    id: 'rule-drive-temp', name: 'Storage drive hot', condition: 'a pool drive reads ≥ {hdd} (hard drive), ≥ {ssd} (SSD) or ≥ {nvme} (NVMe)', severity: 'warning', defaultEnabled: true,
    limits: [
      { key: 'hdd', label: 'Hard drive at or above', unit: '°C', default: 55, min: 30, max: 80, step: 1 },
      { key: 'ssd', label: 'SSD at or above', unit: '°C', default: 65, min: 30, max: 100, step: 1 },
      { key: 'nvme', label: 'NVMe drive at or above', unit: '°C', default: 75, min: 30, max: 100, step: 1 },
    ],
    note: 'Read every 10 minutes.',
    title: (id) => `${id}: drive is hot`,
  },
  {
    id: 'rule-pool-space', name: 'Storage filling up', condition: 'a pool is ≥ {used} full', severity: 'warning', defaultEnabled: true,
    limits: [{ key: 'used', label: 'Pool used', unit: '%', default: 85, min: 10, max: 99, step: 1 }],
    title: (id) => `${id}: pool is filling up`,
  },
]

const defOf = (id: string): RuleDef => {
  const r = RULES.find((x) => x.id === id)
  if (!r) throw new Error(`Unknown rule ${id}`)
  return r
}
const ms = (l: LimitDef, value: number): number => value * (l.unit === 'min' ? 60_000 : 1000)

const KEEP_INCIDENTS = 500

/** Built-in rules over live telemetry and the kernel log; incidents persist in SQLite. */
export class AlertEngine {
  private db: FleetDb
  private now: () => number
  private since = new Map<string, number>()
  private everUp = new Map<string, Set<string>>()
  private lastXid = new Map<string, number>()
  /** every node's RDMA error counters (the network page shows their totals) */
  readonly roce = new RoceErrors()
  /** every rule's limits: the operator's, else the defaults */
  private limits = new Map<string, Limits>()
  private onChange: () => void
  /** nodes in maintenance: no new incidents, open ones close */
  muted: (nodeId: string) => boolean = () => false
  /** hears about every incident that opens */
  opened: (incident: Incident) => void = () => undefined

  constructor(db: FleetDb, onChange: () => void, now: () => number = Date.now) {
    this.db = db
    this.onChange = onChange
    this.now = now
    db.db.exec('CREATE TABLE IF NOT EXISTS incidents (id TEXT PRIMARY KEY, started INTEGER NOT NULL, open INTEGER NOT NULL, data TEXT NOT NULL)')
    for (const r of RULES) this.limits.set(r.id, this.loadLimits(r))
  }

  rules(): AlertRule[] {
    return RULES.map(({ id, name, condition, severity, note, limits }) => ({
      id, name, condition, severity, enabled: this.enabled(id), limits: limits.map((l) => ({ ...l, value: this.limits.get(id)![l.key] })), ...(note && { note }),
    }))
  }

  /** Stored limits over the defaults; one a later version no longer has, or no longer allows, is left out. */
  private loadLimits(rule: RuleDef): Limits {
    let saved: Record<string, unknown> = {}
    try {
      saved = (JSON.parse(this.db.get(`rule-limits:${rule.id}`) ?? '{}') as Record<string, unknown> | null) ?? {}
    } catch {
      // unreadable: the defaults
    }
    return Object.fromEntries(rule.limits.map((l) => [l.key, limitProblem(l, saved[l.key]) === null ? (saved[l.key] as number) : l.default]))
  }

  /** One of a rule's limits, in its own unit. */
  limit(ruleId: string, key: string): number {
    const v = this.limits.get(ruleId)?.[key]
    if (v === undefined) throw new Error(`Rule ${ruleId} has no limit ${key}`)
    return v
  }

  /** How long a rule's condition must last before it counts. */
  private holdMs(rule: RuleDef): number {
    const l = rule.limits.find((x) => x.key === 'hold')
    return l ? ms(l, this.limit(rule.id, 'hold')) : 0
  }

  /** Change some of a rule's limits; the others stay as they are. Throws, changing nothing, if one is out of range. */
  setLimits(id: string, input: Record<string, unknown>): void {
    const rule = defOf(id)
    const before = this.limits.get(id)!
    const next = { ...before }
    for (const [key, v] of Object.entries(input)) {
      const l = rule.limits.find((x) => x.key === key)
      if (!l) throw new Error(`${rule.name} has no limit called ${key}`)
      const problem = limitProblem(l, v)
      if (problem) throw new Error(`${l.label}: ${problem}`)
      next[key] = Math.round((v as number) * 100) / 100
    }
    const changes = rule.limits.filter((l) => next[l.key] !== before[l.key]).map((l) => `${l.label.toLowerCase()} ${formatLimit(l, before[l.key])} → ${formatLimit(l, next[l.key])}`)
    if (!changes.length) return
    this.limits.set(id, next)
    // only what differs from the defaults, so a default that changes in a later version still reaches the rest
    this.db.set(`rule-limits:${id}`, JSON.stringify(Object.fromEntries(rule.limits.filter((l) => next[l.key] !== l.default).map((l) => [l.key, next[l.key]]))))
    // an open incident may close because of this, not because the node recovered: its timeline says so
    for (const inc of this.open().filter((i) => i.ruleId === id)) {
      inc.timeline.push({ ts: this.now(), text: `Limit changed: ${changes.join(', ')}` })
      this.save(inc)
    }
    this.db.addActivity('alert', `Limit changed for ${rule.name}: ${changes.join(', ')}`, null)
    this.onChange()
  }

  private enabled(id: string): boolean {
    const v = this.db.get(`rule:${id}`)
    return v === null ? (RULES.find((r) => r.id === id)?.defaultEnabled ?? false) : v === '1'
  }

  setEnabled(id: string, enabled: boolean): void {
    defOf(id)
    this.db.set(`rule:${id}`, enabled ? '1' : '0')
    // a disabled rule's open incidents close with it
    if (!enabled) for (const inc of this.open().filter((i) => i.ruleId === id)) this.resolve(inc, 'Rule disabled')
    this.onChange()
  }

  list(): Incident[] {
    const rows = this.db.db.prepare('SELECT data FROM incidents ORDER BY started DESC LIMIT ?').all(KEEP_INCIDENTS) as { data: string }[]
    return rows.map((r) => JSON.parse(r.data) as Incident)
  }

  private open(): Incident[] {
    return (this.db.db.prepare('SELECT data FROM incidents WHERE open = 1').all() as { data: string }[]).map((r) => JSON.parse(r.data) as Incident)
  }

  activeCount(): number {
    return (this.db.db.prepare('SELECT count(*) AS n FROM incidents WHERE open = 1').get() as { n: number }).n
  }

  /** Incident windows for the log histogram. */
  bands(): LogIncidentBand[] {
    const now = this.now()
    return this.list().map((i) => ({ id: i.id, from: i.startedAt, to: i.resolvedAt ?? now, label: i.title }))
  }

  private save(inc: Incident): void {
    this.db.db
      .prepare('INSERT OR REPLACE INTO incidents (id, started, open, data) VALUES (?, ?, ?, ?)')
      .run(inc.id, inc.startedAt, inc.status === 'ongoing' ? 1 : 0, JSON.stringify(inc))
  }

  private openIncident(ruleId: string, severity: IncidentSeverity, nodeId: string | null, title: string, detail: string, key?: string): void {
    const now = this.now()
    const id = `inc-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const incident: Incident = { id, ...(key !== undefined && { key }), title, severity, status: 'ongoing', nodeId, ruleId, startedAt: now, resolvedAt: null, timeline: [{ ts: now, text: detail }] }
    this.save(incident)
    this.db.addActivity('alert', `${title}: ${detail}`, nodeId)
    this.onChange()
    this.opened(incident)
  }

  private resolve(inc: Incident, why: string): void {
    const now = this.now()
    inc.status = 'resolved'
    inc.resolvedAt = now
    inc.timeline.push({ ts: now, text: why })
    this.save(inc)
    this.db.addActivity('alert', `${inc.title} resolved`, inc.nodeId)
  }

  resolveById(id: string): void {
    const inc = this.open().find((i) => i.id === id)
    if (!inc) throw new Error('No ongoing incident with that id')
    this.resolve(inc, 'Resolved by operator')
    this.since.delete(`${inc.ruleId}|${inc.nodeId}`)
    // errors already in the window would open it again at once
    if (inc.nodeId && inc.ruleId.startsWith('rule-roce-')) this.roce.settle(inc.nodeId)
    this.onChange()
  }

  /** Every tick: open incidents for conditions that held long enough, resolve the ones that cleared. */
  evaluate(nodes: NodeState[]): void {
    const now = this.now()
    const open = this.open()
    let changed = false
    for (const n of nodes) {
      if (this.muted(n.id)) {
        for (const inc of open.filter((i) => i.nodeId === n.id)) {
          this.resolve(inc, 'Node in maintenance')
          changed = true
        }
        for (const rule of RULES) this.since.delete(`${rule.id}|${n.id}`)
        continue
      }
      const up = this.everUp.get(n.id) ?? new Set<string>()
      for (const [i, s] of Object.entries(n.sample?.links ?? {})) if (s === 'up') up.add(i)
      this.everUp.set(n.id, up)
      const ctx: RuleContext = { everUp: up, rdma: (kind, l) => this.roce.risen(n.id, kind, now - l.window * 60_000, l.errors) }
      for (const rule of RULES) {
        if (!rule.check || !this.enabled(rule.id)) continue
        const key = `${rule.id}|${n.id}`
        const detail = rule.check(n, ctx, this.limits.get(rule.id)!)
        const current = open.find((i) => i.ruleId === rule.id && i.nodeId === n.id)
        if (detail) {
          const t0 = this.since.get(key) ?? now
          this.since.set(key, t0)
          if (!current && now - t0 >= this.holdMs(rule)) {
            this.openIncident(rule.id, rule.severity, n.id, rule.title(n.id), detail)
            changed = true
          }
        } else {
          this.since.delete(key)
          if (current) {
            this.resolve(current, 'Condition cleared')
            changed = true
          }
        }
      }
    }
    const quietMin = this.limit('rule-xid', 'quiet')
    for (const inc of open.filter((i) => i.ruleId === 'rule-xid')) {
      if (now - (this.lastXid.get(inc.nodeId ?? '') ?? inc.startedAt) > quietMin * 60_000) {
        this.resolve(inc, `No Xid for ${quietMin} min`)
        changed = true
      }
    }
    if (changed) this.onChange()
  }

  /** last state reported per fleet-level condition, so a steady one costs no query */
  private external = new Map<string, boolean>()

  /** A condition that isn't about one box (the cooling controller, a fan): open with a detail, clear with null. */
  report(ruleId: string, key: string, title: string, detail: string | null): void {
    const k = `${ruleId}|${key}`
    const on = detail !== null && this.enabled(ruleId)
    if (this.external.get(k) === on) return
    this.external.set(k, on)
    // (one from before incidents had keys goes by its title)
    const current = this.open().find((i) => i.ruleId === ruleId && i.nodeId === null && (i.key === undefined ? i.title === title : i.key === key))
    if (on && !current) this.openIncident(ruleId, defOf(ruleId).severity, null, title, detail, key)
    else if (!on && current) {
      this.resolve(current, 'Condition cleared')
      this.onChange()
    }
  }

  /** A node's RDMA error counters, every 30 s. */
  onRoce(nodeId: string, reading: RoceReading): void {
    this.roce.record(nodeId, this.now(), reading)
  }

  /** Kernel lines: an Xid opens (or extends) the node's Xid incident. */
  onLog(l: LogLine): void {
    if (l.source !== 'kernel' || !l.attributes.xid || !this.enabled('rule-xid') || this.muted(l.host)) return
    // backfilled history doesn't open incidents
    if (this.now() - l.ts > this.limit('rule-xid', 'quiet') * 60_000) return
    this.lastXid.set(l.host, l.ts)
    const current = this.open().find((i) => i.ruleId === 'rule-xid' && i.nodeId === l.host)
    if (current) {
      if (current.timeline.length < 50) {
        current.timeline.push({ ts: l.ts, text: `Xid ${l.attributes.xid}: ${l.message.slice(0, 160)}` })
        this.save(current)
        this.onChange()
      }
      return
    }
    this.openIncident('rule-xid', 'critical', l.host, `${l.host} GPU Xid ${l.attributes.xid}`, l.message.slice(0, 200))
  }
}
