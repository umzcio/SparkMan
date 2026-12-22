import { execFileSync } from 'node:child_process'
import { closeSync, constants, createReadStream, existsSync, openSync, readdirSync, readFileSync, realpathSync, writeSync, type ReadStream } from 'node:fs'
import path from 'node:path'
import type { CoolingPoint, CoolingState, Fan, RackFan, TimeRange } from '../../src/api/types.ts'
import {
  DEFAULT_POLICY, DEFAULT_RACK_POLICY, RACK_SMOOTHING, rackTarget, stepDuty, validatePolicy, validateRackPolicy, zoneTarget,
  type CoolingPolicy, type DutyState, type FanReason, type RackPolicy, type RackReason, type Thermal,
} from '../../src/lib/cooling.ts'
import type { FleetDb } from './db.ts'

// The rack's front fans and its rack fan: a Pico on USB (firmware/pico-fan) applies PWM and reads tach; this
// decides the speeds. The rack fan (on the rack's roof) is its own channel with its own modes, apart from the
// zoned front fans.

const PICO_VID = '2e8a'
const FAN_IDS = ['fan-1', 'fan-2', 'fan-3']
/** the Pico's channel for each fan above: its first channel (GP21/GP20) is the right-hand fan, so the order runs backwards */
const PICO_CHANNEL = [2, 1, 0]
/** P14s top out near 1,800 RPM on the tach */
export const FAN_MAX_RPM = 1850
export const WATCHDOG_MS = 10_000
/** the Pico reports every second; three missed reports and it counts as gone */
const SILENT_MS = 3_000
/** below this a driven fan counts as standing still (how long, and at what duty, are the stall alert's limits) */
const STALL_RPM = 50
/** history goes to the fleet db every this many ticks: 2 s, the node metrics' cadence */
const STORE_EVERY = 2
/** a failing db write is logged at most this often; the fans don't wait on it */
const STORE_LOG_MS = 60_000
const RETRY_MS = 5_000
/** the rack fan's Pico channel (after the three front fans), for the tach test */
const RACK_CHANNEL = 3
export const RACK_ID = 'rack'
/** four 120 mm fans on one splitter; 100 % read about 3,000 RPM on the tach */
export const RACK_MAX_RPM = 3000
/** the probe reports every second; this long without a reading and it counts as lost: temp mode then runs 100 % */
export const PROBE_LOST_MS = 10_000

export interface PicoReport {
  rpm: number[]
  duty: number[]
  fw: string
  failsafe: boolean
  /** the rack fan (firmware 0.2+); absent from older firmware */
  rack?: { rpm: number; duty: number; tempC: number | null; probe: string | null }
}

/** One report line from the Pico, or null when it isn't one. */
export function parseReport(v: Record<string, unknown>): PicoReport | null {
  if (!Array.isArray(v.rpm) || !Array.isArray(v.duty)) return null
  const r: PicoReport = { rpm: v.rpm as number[], duty: v.duty as number[], fw: String(v.fw ?? ''), failsafe: v.failsafe === true }
  if (typeof v.rackRpm === 'number' && typeof v.rackDuty === 'number') {
    r.rack = {
      rpm: v.rackRpm,
      duty: v.rackDuty,
      tempC: typeof v.rackTempC === 'number' && Number.isFinite(v.rackTempC) ? v.rackTempC : null,
      probe: typeof v.rackProbe === 'string' && v.rackProbe ? v.rackProbe : null,
    }
  }
  return r
}

/** The serial side, swappable in tests. */
export interface PicoLink {
  /** the device in use, or null while there is none */
  readonly port: string | null
  /** open (or re-open) when closed; called every tick */
  poll(): void
  /** the front fans by Pico channel, and the rack fan */
  send(duty: number[], rack: number): void
  /** any other firmware command ({"cmd": …}) */
  command(msg: Record<string, unknown>): void
  close(): void
}

/** The Pico's tty: SPARKMAN_FAN_PORT, else the first ttyACM whose USB vendor is Raspberry Pi. */
export function findPicoPort(env = process.env): string | null {
  if (env.SPARKMAN_FAN_PORT) return existsSync(env.SPARKMAN_FAN_PORT) ? env.SPARKMAN_FAN_PORT : null
  let ttys: string[] = []
  try {
    ttys = readdirSync('/sys/class/tty').filter((t) => t.startsWith('ttyACM')).sort()
  } catch {
    return null
  }
  for (const t of ttys) {
    try {
      // .../usb1/1-2/1-2:1.0 is the interface; the vendor id lives on the device above it
      const iface = realpathSync(`/sys/class/tty/${t}/device`)
      if (readFileSync(path.join(iface, '..', 'idVendor'), 'utf8').trim() === PICO_VID) return `/dev/${t}`
    } catch {
      // not a USB tty
    }
  }
  return null
}

/** Newline-delimited JSON over the Pico's USB CDC tty. */
export class SerialPicoLink implements PicoLink {
  port: string | null = null
  private fd: number | null = null
  private stream: ReadStream | null = null
  private buf = ''
  private retryAt = 0
  private find: () => string | null
  private onReport: (r: PicoReport) => void

  constructor(onReport: (r: PicoReport) => void, find: () => string | null = findPicoPort) {
    this.onReport = onReport
    this.find = find
  }

  poll(): void {
    if (this.fd !== null || Date.now() < this.retryAt) return
    this.retryAt = Date.now() + RETRY_MS
    const port = this.find()
    if (!port) return
    try {
      // raw, no echo, and no hang-up on close (that would reset nothing on a Pico, but keeps the line quiet)
      execFileSync('stty', ['-F', port, '115200', 'raw', '-echo', '-hupcl'], { stdio: 'ignore' })
      this.fd = openSync(port, constants.O_RDWR | constants.O_NOCTTY)
    } catch (e) {
      console.warn(`[cooling] can't open ${port}: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    this.port = port
    this.buf = ''
    this.stream = createReadStream('', { fd: this.fd, autoClose: false, encoding: 'utf8' })
    this.stream.on('data', (chunk) => this.read(String(chunk)))
    this.stream.on('error', () => this.close())
    this.stream.on('end', () => this.close())
    console.log(`[cooling] Pico on ${port}`)
  }

  private read(chunk: string): void {
    this.buf += chunk
    let nl: number
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (!line.startsWith('{')) continue
      try {
        const r = parseReport(JSON.parse(line) as Record<string, unknown>)
        if (r) this.onReport(r)
      } catch {
        // a line cut by a reconnect
      }
    }
    if (this.buf.length > 4096) this.buf = ''
  }

  send(duty: number[], rack: number): void {
    // firmware before 0.2 ignores "rack"
    this.command({ duty, rack })
  }

  command(msg: Record<string, unknown>): void {
    if (this.fd === null) return
    try {
      writeSync(this.fd, JSON.stringify(msg) + '\n')
    } catch {
      this.close()
    }
  }

  close(): void {
    this.stream?.destroy()
    this.stream = null
    if (this.fd !== null) {
      try {
        closeSync(this.fd)
      } catch {
        // already gone with the device
      }
    }
    if (this.port) console.warn(`[cooling] lost the Pico on ${this.port}`)
    this.fd = null
    this.port = null
  }
}

/** What the cooling loop needs from the fleet. */
export interface CoolingHost {
  /** the shelf the fans cool */
  shelf: number
  /** that shelf's boxes in rack order */
  fanShelf(): string[]
  /** null when the box is offline, rebooting or silent */
  thermal(nodeId: string): Thermal
  /** in maintenance and down: left out of its zone instead of running the fan flat out */
  away(nodeId: string): boolean
  activity(text: string): void
  /** open (detail) or clear (null) a fleet-level cooling incident */
  incident(ruleId: 'rule-cooling-link' | 'rule-fan-stall' | 'rule-rack-probe', key: string, title: string, detail: string | null): void
  /** one of those rules' limits, as the operator set it; it times alerts and never steers a fan */
  limit(ruleId: 'rule-cooling-link' | 'rule-fan-stall' | 'rule-rack-probe', key: string): number
  changed(): void
}

interface FanRuntime {
  id: string
  name: string
  nodeIds: string[]
  state: DutyState | null
  manualDuty: number | null
  reason: FanReason
  zeroSince: number | null
}

interface RackRuntime {
  policy: RackPolicy
  /** the last probe that reported (persisted: once seen, temp mode is allowed and a loss raises an alert) */
  probe: { id: string; seenAt: number } | null
  state: DutyState | null
  reason: RackReason
  /** last reading's time, or when this run started */
  tempAt: number
  tempC: number | null
  zeroSince: number | null
}

export class CoolingManager {
  private host: CoolingHost
  private db: FleetDb
  private now: () => number
  readonly link: PicoLink
  policy: CoolingPolicy
  private fans: FanRuntime[]
  private rack: RackRuntime
  private report: (PicoReport & { at: number }) | null = null
  /** the latest control step's readings (history lives in the fleet db) */
  private last: CoolingPoint | null = null
  private storeErrorAt = 0
  private timer: NodeJS.Timeout | null = null
  private ticks = 0
  private silentSince: number | null = null

  constructor(host: CoolingHost, db: FleetDb, opts: { now?: () => number; link?: PicoLink } = {}) {
    this.host = host
    this.db = db
    this.now = opts.now ?? Date.now
    this.link = opts.link ?? new SerialPicoLink((r) => this.onReport(r))
    this.policy = this.load('cooling:policy', structuredClone(DEFAULT_POLICY))
    const zones = this.load<Record<string, string[]> | null>('cooling:zones', null) ?? this.defaultZones()
    const manual = this.load<Record<string, number | null>>('cooling:manual', {})
    this.fans = FAN_IDS.map((id, i) => ({
      id, name: `Fan ${i + 1}`, nodeIds: zones[id] ?? [], state: null, manualDuty: manual[id] ?? null, reason: { kind: 'idle' }, zeroSince: null,
    }))
    const rackPolicy = { ...structuredClone(DEFAULT_RACK_POLICY), ...this.load<Partial<RackPolicy>>('cooling:rack', {}) }
    this.rack = {
      policy: validateRackPolicy(rackPolicy) ? structuredClone(DEFAULT_RACK_POLICY) : rackPolicy,
      probe: this.load<RackRuntime['probe']>('cooling:rack-probe', null),
      state: null, reason: { kind: 'fixed' }, tempAt: this.now(), tempC: null, zeroSince: null,
    }
  }

  private load<T>(key: string, fallback: T): T {
    const v = this.db.get(key)
    if (v === null) return fallback
    try {
      return JSON.parse(v) as T
    } catch {
      return fallback
    }
  }

  /** the fan shelf in rack order, split into three runs of boxes */
  private defaultZones(): Record<string, string[]> {
    const shelf = this.host.fanShelf()
    const per = Math.ceil(shelf.length / FAN_IDS.length)
    return Object.fromEntries(FAN_IDS.map((id, i) => [id, shelf.slice(i * per, (i + 1) * per)]))
  }

  start(): void {
    this.link.poll()
    this.timer = setInterval(() => this.step(), 1_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.link.close()
  }

  onReport(r: PicoReport): void {
    this.report = { ...r, at: this.now() }
  }

  private connected(now: number): boolean {
    return this.report !== null && this.link.port !== null && now - this.report.at < SILENT_MS
  }

  /** the Pico's own failsafe, or ours by its rules when it has gone quiet */
  private failsafe(now: number): boolean {
    if (this.connected(now)) return this.report!.failsafe
    return this.silentSince !== null && now - this.silentSince >= WATCHDOG_MS
  }

  step(): void {
    const now = this.now()
    this.link.poll()
    const connected = this.connected(now)
    this.silentSince = connected ? null : (this.silentSince ?? now)
    const failsafe = this.failsafe(now)
    const point: CoolingPoint = { t: now, duty: {}, rpm: {}, zoneTempC: {}, zoneNode: {} }
    this.fans.forEach((f, i) => {
      const zone = f.nodeIds.filter((id) => !this.host.away(id)).map((id) => ({ id, thermal: this.host.thermal(id) }))
      if (f.manualDuty !== null) {
        f.state = { duty: f.manualDuty, heldAt: now, at: now }
        f.reason = { kind: 'manual' }
      } else {
        const target = zoneTarget(this.policy, zone)
        f.state = stepDuty(f.state, target.duty, now, this.policy)
        f.reason = target.reason
      }
      // what the fan really gets: the Pico's word while it talks, 100 % once its watchdog has fired
      const ch = PICO_CHANNEL[i]
      const applied = failsafe ? 100 : connected ? (this.report!.duty[ch] ?? f.state.duty) : f.state.duty
      if (failsafe) f.reason = { kind: 'failsafe' }
      const rpm = connected ? (this.report!.rpm[ch] ?? 0) : 0
      f.zeroSince = connected && applied >= this.host.limit('rule-fan-stall', 'duty') && rpm < STALL_RPM ? (f.zeroSince ?? now) : null
      const hottest = zone.reduce<{ id: string; t: number } | null>((h, z) => (z.thermal && (!h || z.thermal.gpuTempC > h.t) ? { id: z.id, t: z.thermal.gpuTempC } : h), null)
      point.duty[f.id] = Math.round(applied)
      point.rpm[f.id] = rpm
      point.zoneTempC[f.id] = hottest ? hottest.t : null
      point.zoneNode![f.id] = hottest ? hottest.id : null
    })
    const duty: number[] = []
    this.fans.forEach((f, i) => (duty[PICO_CHANNEL[i]] = Math.round(f.state?.duty ?? 100)))
    const rack = this.stepRack(now, connected, failsafe)
    if (rack) point.rack = rack
    this.link.send(duty, Math.round(this.rack.state?.duty ?? 100))
    this.last = point
    this.alerts(now)
    ++this.ticks
    if (this.ticks % STORE_EVERY === 0) this.store(point)
    // the page polls on this topic; every other second is plenty for spinning blades
    if (this.ticks % 2 === 0) this.host.changed()
  }

  /** Keep a point in the fleet db. Never throws: a full disk or a locked db must not stop the fans. */
  private store(point: CoolingPoint): void {
    try {
      this.db.addCoolingPoint(point)
    } catch (e) {
      if (point.t - this.storeErrorAt >= STORE_LOG_MS) {
        this.storeErrorAt = point.t
        console.warn(`[cooling] can't save cooling history: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }

  /** the Pico's rack fields, when it is talking and its firmware has them */
  private rackReport(connected: boolean): PicoReport['rack'] | null {
    return connected ? (this.report!.rack ?? null) : null
  }

  private probeLost(now: number): boolean {
    return this.rack.probe !== null && this.rack.tempC === null && now - this.rack.tempAt >= PROBE_LOST_MS
  }

  private stepRack(now: number, connected: boolean, failsafe: boolean): CoolingPoint['rack'] | null {
    const r = this.rack
    const rep = this.rackReport(connected)
    if (rep?.tempC != null) {
      r.tempC = rep.tempC
      r.tempAt = now
      if (rep.probe && (r.probe?.id !== rep.probe || now - r.probe.seenAt >= 3_600_000)) {
        if (r.probe?.id !== rep.probe) this.host.activity(r.probe ? `Rack probe changed to ${rep.probe}` : `Rack probe found (${rep.probe})`)
        r.probe = { id: rep.probe, seenAt: now }
        this.db.set('cooling:rack-probe', JSON.stringify(r.probe))
      }
    } else if (rep) {
      r.tempC = null
    }
    // a probe gone quiet holds the last speed until it counts as lost (then temp mode runs 100 %)
    const temp = r.tempC ?? (this.probeLost(now) ? null : undefined)
    if (temp !== undefined || r.policy.mode === 'fixed' || r.probe === null) {
      const target = rackTarget(r.policy, temp ?? null, r.probe !== null)
      r.state = target.reason.kind === 'temp' ? stepDuty(r.state, target.duty, now, RACK_SMOOTHING) : { duty: target.duty, heldAt: now, at: now }
      r.reason = target.reason
    }
    if (failsafe) r.reason = { kind: 'failsafe' }
    else if (connected && !rep) r.reason = { kind: 'firmware' }
    if (!rep) {
      r.zeroSince = null
      return null
    }
    const applied = failsafe ? 100 : rep.duty
    r.zeroSince = applied >= this.host.limit('rule-fan-stall', 'duty') && rep.rpm < STALL_RPM ? (r.zeroSince ?? now) : null
    return { duty: Math.round(applied), rpm: rep.rpm, tempC: r.tempC }
  }

  /** driven, and standing still for as long as the stall alert waits */
  private stalled(f: { zeroSince: number | null }, now: number): boolean {
    return f.zeroSince !== null && now - f.zeroSince >= this.host.limit('rule-fan-stall', 'hold') * 1000
  }

  private alerts(now: number): void {
    const silent = this.silentSince !== null && now - this.silentSince >= this.host.limit('rule-cooling-link', 'hold') * 1000
    this.host.incident('rule-cooling-link', 'pico', 'Cooling controller offline', silent ? `No report from the Pico${this.link.port ? ` on ${this.link.port}` : ' (no Pico on USB)'}; it runs every fan at 100 %` : null)
    for (const f of this.fans) {
      const stalled = this.stalled(f, now)
      this.host.incident('rule-fan-stall', f.id, `${f.name} stalled`, stalled ? `Tach reads 0 RPM at ${Math.round(f.state?.duty ?? 0)}% — cooling ${f.nodeIds.join(', ') || 'no boxes'}` : null)
    }
    const r = this.rack
    const rackStalled = this.stalled(r, now)
    this.host.incident('rule-fan-stall', RACK_ID, 'Rack fan stalled', rackStalled ? `Tach reads 0 RPM at ${Math.round(r.state?.duty ?? 0)}% — the fans on the rack's roof` : null)
    // only once a probe has been seen (temp mode needs one first), and not while the Pico itself is gone
    const lost = this.connected(now) && this.probeLost(now) && now - r.tempAt >= this.host.limit('rule-rack-probe', 'hold') * 1000
    this.host.incident('rule-rack-probe', RACK_ID, 'Rack probe lost', lost
      ? `No reading from the rack-air probe${r.probe ? ` ${r.probe.id}` : ''} for ${Math.round((now - r.tempAt) / 1000)} s; ${r.policy.mode === 'temp' ? 'the rack fan runs at 100 % until it is back' : `the rack fan stays at its fixed ${r.policy.fixedDuty} %`}`
      : null)
  }

  private rackState(now: number): RackFan {
    const r = this.rack
    const connected = this.connected(now)
    const rep = this.rackReport(connected)
    const last = this.last?.rack
    const supported = rep !== null || (!connected && this.report?.rack !== undefined)
    return {
      name: 'Rack fan',
      supported,
      duty: supported ? (last?.duty ?? Math.round(r.state?.duty ?? 100)) : null,
      rpm: supported ? (connected ? (last?.rpm ?? 0) : 0) : null,
      maxRpm: RACK_MAX_RPM,
      mode: r.policy.mode,
      fixedDuty: r.policy.fixedDuty,
      curve: structuredClone(r.policy.curve),
      reason: { ...r.reason },
      tempC: rep ? r.tempC : null,
      probeId: rep?.probe ?? r.probe?.id ?? null,
      probeSeen: r.probe !== null,
      probeLost: connected && this.probeLost(now),
      stalled: this.stalled(r, now),
    }
  }

  state(): CoolingState {
    const now = this.now()
    const last = this.last
    return {
      controller: {
        connected: this.connected(now),
        port: this.link.port ?? findPicoPort() ?? 'not found',
        firmware: this.report?.fw ?? 'unknown',
        lastHeartbeatAt: this.report?.at ?? null,
        watchdogMs: WATCHDOG_MS,
        failsafe: this.failsafe(now),
      },
      fans: this.fans.map(
        (f): Fan => ({
          id: f.id,
          name: f.name,
          nodeIds: [...f.nodeIds],
          duty: last?.duty[f.id] ?? Math.round(f.state?.duty ?? 100),
          rpm: last?.rpm[f.id] ?? 0,
          mode: f.manualDuty === null ? 'auto' : 'manual',
          manualDuty: f.manualDuty,
          reason: { ...f.reason },
          stalled: this.stalled(f, now),
        }),
      ),
      policy: structuredClone(this.policy),
      maxRpm: FAN_MAX_RPM,
      shelf: this.host.shelf,
      rack: this.rackState(now),
    }
  }

  /** SERIES_POINTS buckets over the range from the fleet db (bucket averages; 2 s samples for a day, then minutes) */
  series(range: TimeRange): CoolingPoint[] {
    return this.db.coolingSeries(range, this.now())
  }

  setOverride(fanId: string, duty: number | null): void {
    const f = this.fans.find((x) => x.id === fanId)
    if (!f) throw new CoolingError('not-found', `Fan ${fanId} not found`)
    if (duty !== null && !(Number.isFinite(duty) && duty >= 0 && duty <= 100)) throw new CoolingError('invalid', 'Fan speed must be 0–100 %')
    if (!this.connected(this.now())) throw new CoolingError('unavailable', 'The Pico isn’t answering — fan speeds can change once it’s back')
    f.manualDuty = duty === null ? null : Math.round(duty)
    this.db.set('cooling:manual', JSON.stringify(Object.fromEntries(this.fans.map((x) => [x.id, x.manualDuty]))))
    this.host.activity(duty === null ? `${f.name} back to auto` : `${f.name} pinned to ${Math.round(duty)}%`)
    this.step()
    this.host.changed()
  }

  /** The Pico holds this fan's tach line low: it reads 0 RPM while still spinning, so the stall alert can be tested. */
  tachTest(fanId: string, seconds: number): void {
    const i = this.fans.findIndex((x) => x.id === fanId)
    if (i < 0 && fanId !== RACK_ID) throw new CoolingError('not-found', `Fan ${fanId} not found`)
    if (!(Number.isFinite(seconds) && seconds >= 1 && seconds <= 60)) throw new CoolingError('invalid', 'Test length must be 1–60 s')
    const now = this.now()
    if (!this.connected(now)) throw new CoolingError('unavailable', 'The Pico isn’t answering')
    if (i < 0 && !this.rackReport(true)) throw new CoolingError('unavailable', 'The rack fan needs Pico firmware 0.2')
    this.link.command({ cmd: 'tach-test', ch: i < 0 ? RACK_CHANNEL : PICO_CHANNEL[i], s: Math.round(seconds) })
    this.host.activity(`${i < 0 ? 'Rack fan' : this.fans[i].name}: tach held at 0 for ${Math.round(seconds)} s (stall alert test)`)
  }

  /** The rack fan's settings: mode, fixed speed, curve. Temp mode needs a probe to have reported once. */
  setRack(patch: Partial<RackPolicy>): void {
    if (!patch || typeof patch !== 'object') throw new CoolingError('invalid', 'Expected rack fan settings')
    const known: (keyof RackPolicy)[] = ['mode', 'fixedDuty', 'curve']
    const next: RackPolicy = { ...this.rack.policy, ...structuredClone(Object.fromEntries(Object.entries(patch).filter(([k]) => known.includes(k as keyof RackPolicy)))) }
    if (typeof next.fixedDuty === 'number') next.fixedDuty = Math.round(next.fixedDuty)
    const err = validateRackPolicy(next)
    if (err) throw new CoolingError('invalid', err)
    if (next.mode === 'temp' && this.rack.probe === null) throw new CoolingError('invalid', 'No rack probe has reported yet: the rack fan stays on its fixed speed until one does')
    const prev = this.rack.policy
    this.rack.policy = next
    this.db.set('cooling:rack', JSON.stringify(next))
    if (next.mode !== prev.mode) this.host.activity(next.mode === 'temp' ? 'Rack fan follows rack air' : `Rack fan fixed at ${next.fixedDuty}%`)
    else if (next.fixedDuty !== prev.fixedDuty) this.host.activity(`Rack fan fixed at ${next.fixedDuty}%`)
    if (JSON.stringify(next.curve) !== JSON.stringify(prev.curve)) this.host.activity('Rack fan curve updated')
    this.step()
    this.host.changed()
  }

  setPolicy(patch: Partial<CoolingPolicy>): void {
    const next: CoolingPolicy = { ...this.policy, ...structuredClone(patch) }
    const err = validatePolicy(next)
    if (err) throw new CoolingError('invalid', err)
    this.policy = next
    this.db.set('cooling:policy', JSON.stringify(next))
    this.host.activity('Fan curve updated')
    this.host.changed()
  }

  setZones(zones: Record<string, string[]>): void {
    if (FAN_IDS.some((id) => !Array.isArray(zones[id])) || Object.keys(zones).some((k) => !FAN_IDS.includes(k))) throw new CoolingError('invalid', 'Give every fan a zone')
    const shelf = new Set(this.host.fanShelf())
    const seen = new Set<string>()
    for (const nodeId of Object.values(zones).flat()) {
      if (!shelf.has(nodeId)) throw new CoolingError('invalid', `${nodeId} isn’t on the fan shelf`)
      if (seen.has(nodeId)) throw new CoolingError('invalid', `${nodeId} is in two zones`)
      seen.add(nodeId)
    }
    for (const f of this.fans) f.nodeIds = [...zones[f.id]]
    this.db.set('cooling:zones', JSON.stringify(zones))
    this.host.activity('Fan zones updated')
    this.host.changed()
  }
}

export class CoolingError extends Error {
  readonly kind: 'not-found' | 'invalid' | 'unavailable'
  constructor(kind: CoolingError['kind'], message: string) {
    super(message)
    this.kind = kind
  }
}
