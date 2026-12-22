// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { LogLine, NodeLiveStats } from '../../src/api/types.ts'
import { limitProblem } from '../../src/lib/alert-limits.ts'
import { AlertEngine, RULES, type NodeState } from './alerts.ts'
import { FleetDb } from './db.ts'
import type { RawSample } from './sample.ts'

const live = (over: Partial<NodeLiveStats> = {}): NodeLiveStats => ({
  gpuUtil: 10, memUsedGB: 10, gpuPowerW: 20, gpuTempC: 50, acpiTempC: 45, cpuUtil: 5, diskUsedPct: 40, throttling: false, ...over,
})
const sample = (links: Record<string, string> = {}): RawSample => ({
  t: 0, cpu: [], mem: { MemTotal: 128_000_000, MemAvailable: 100_000_000 }, gpu: null, acpi: [], hwmon: {}, net: {}, disk: {}, fs: [1, 0], links, up: 1,
})

function setup(db = new FleetDb(':memory:')) {
  let t = 1_000_000_000
  let changes = 0
  const engine = new AlertEngine(db, () => changes++, () => t)
  return { engine, db, advance: (s: number) => (t += s * 1000), now: () => t, changes: () => changes }
}

describe('AlertEngine', () => {
  it('opens after the hold time and resolves when the condition clears', () => {
    const { engine, advance } = setup()
    const hot: NodeState = { id: 'spark-01', status: 'online', live: live({ gpuTempC: 91 }), sample: sample() }
    engine.evaluate([hot])
    advance(60)
    engine.evaluate([hot])
    expect(engine.activeCount()).toBe(0)
    advance(61)
    engine.evaluate([hot])
    expect(engine.list()[0]).toMatchObject({ ruleId: 'rule-gpu-temp', status: 'ongoing', nodeId: 'spark-01', title: 'spark-01 GPU running hot' })
    engine.evaluate([{ ...hot, live: live() }])
    expect(engine.activeCount()).toBe(0)
    expect(engine.list()[0].timeline.map((e) => e.text)).toEqual(['GPU 91 °C', 'Condition cleared'])
  })

  it('treats offline for a minute as critical, and disabling a rule closes its incidents', () => {
    const { engine, advance } = setup()
    const down: NodeState = { id: 'spark-02', status: 'offline', live: null, sample: null }
    engine.evaluate([down])
    advance(61)
    engine.evaluate([down])
    expect(engine.list()[0]).toMatchObject({ severity: 'critical', status: 'ongoing' })
    engine.setEnabled('rule-offline', false)
    expect(engine.activeCount()).toBe(0)
    expect(engine.rules().find((r) => r.id === 'rule-offline')?.enabled).toBe(false)
    advance(120)
    engine.evaluate([down])
    expect(engine.activeCount()).toBe(0)
  })

  it('mutes a node in maintenance: closes its incidents and opens no new ones', () => {
    const { engine, advance } = setup()
    const muted = new Set<string>()
    engine.muted = (id) => muted.has(id)
    const down: NodeState = { id: 'spark-03', status: 'offline', live: null, sample: null }
    engine.evaluate([down])
    advance(61)
    engine.evaluate([down])
    expect(engine.activeCount()).toBe(1)
    muted.add('spark-03')
    engine.evaluate([down])
    expect(engine.activeCount()).toBe(0)
    expect(engine.list()[0].timeline.at(-1)?.text).toBe('Node in maintenance')
    advance(300)
    engine.evaluate([down])
    expect(engine.activeCount()).toBe(0)
    // leaving maintenance restarts the hold time rather than alerting at once
    muted.delete('spark-03')
    engine.evaluate([down])
    expect(engine.activeCount()).toBe(0)
    advance(61)
    engine.evaluate([down])
    expect(engine.activeCount()).toBe(1)
  })

  it('opens an Xid incident from a fresh kernel line, ignores backfill, and clears after 30 quiet minutes', () => {
    const { engine, advance, now } = setup()
    const xid = (ts: number): LogLine => ({ id: '', ts, level: 'error', source: 'kernel', host: 'spark-03', service: 'kernel', message: 'NVRM: Xid (PCI:0000:01:00): 79, GPU has fallen off the bus', pattern: 'x', attributes: { xid: '79' } })
    engine.onLog(xid(now() - 3_600_000))
    expect(engine.activeCount()).toBe(0)
    engine.onLog(xid(now()))
    expect(engine.list()[0]).toMatchObject({ ruleId: 'rule-xid', title: 'spark-03 GPU Xid 79', severity: 'critical' })
    advance(31 * 60)
    engine.evaluate([])
    expect(engine.activeCount()).toBe(0)
  })

  it('flags a ConnectX-7 link that was up and went down', () => {
    const { engine, advance } = setup()
    const n = (s: string): NodeState => ({ id: 'spark-04', status: 'online', live: live(), sample: sample({ enp1s0f0np0: s, enP2p1s0f1np1: 'down' }) })
    engine.evaluate([n('up')])
    engine.evaluate([n('down')])
    advance(31)
    engine.evaluate([n('down')])
    expect(engine.list()[0]).toMatchObject({ ruleId: 'rule-cx7', timeline: [{ text: 'enp1s0f0np0 down' }] })
  })

  it('lets an operator resolve an incident', () => {
    const { engine, advance } = setup()
    const full: NodeState = { id: 'spark-05', status: 'online', live: live({ diskUsedPct: 95 }), sample: sample() }
    engine.evaluate([full])
    advance(61)
    engine.evaluate([full])
    engine.resolveById(engine.list()[0].id)
    expect(engine.list()[0].timeline.at(-1)?.text).toBe('Resolved by operator')
    expect(() => engine.resolveById('nope')).toThrow()
  })

  it('uses the limits an operator set, keeps them across a restart, and goes back to the defaults', () => {
    const { engine, db, advance, changes } = setup()
    const freeGB = (gb: number): NodeState => ({ id: 'spark-06', status: 'online', live: live(), sample: { ...sample(), mem: { MemTotal: 128_000_000, MemAvailable: (gb * 1e9) / 1024 } } })
    const memory = (e: AlertEngine) => Object.fromEntries(e.rules().find((r) => r.id === 'rule-memory')!.limits.map((l) => [l.key, l.value]))
    engine.evaluate([freeGB(1.5)])
    advance(301)
    engine.evaluate([freeGB(1.5)])
    expect(engine.activeCount()).toBe(1)
    const before = changes()
    engine.setLimits('rule-memory', { free: 1 })
    expect(changes()).toBe(before + 1)
    expect(memory(engine)).toEqual({ free: 1, hold: 5 })
    // the incident closes, and its timeline says the limit moved, not the memory
    engine.evaluate([freeGB(1.5)])
    expect(engine.activeCount()).toBe(0)
    expect(engine.list()[0].timeline.map((e) => e.text)).toEqual(['1.5 GB available', 'Limit changed: available memory below 2 GB → 1 GB', 'Condition cleared'])
    expect(db.activity().map((a) => a.text)).toContain('Limit changed for Unified memory exhausted: available memory below 2 GB → 1 GB')
    // a shorter hold counts from when the condition began
    engine.setLimits('rule-memory', { hold: 0.5 })
    engine.evaluate([freeGB(0.8)])
    advance(31)
    engine.evaluate([freeGB(0.8)])
    expect(engine.activeCount()).toBe(1)

    expect(memory(new AlertEngine(db, () => {}))).toEqual({ free: 1, hold: 0.5 })
    engine.setLimits('rule-memory', { free: 2, hold: 5 })
    expect(db.get('rule-limits:rule-memory')).toBe('{}')
  })

  it('opens on RDMA errors that rise on one port, clears when the window is quiet, and stays closed once resolved', () => {
    const { engine, advance } = setup()
    const n: NodeState = { id: 'spark-07', status: 'online', live: live(), sample: sample() }
    const read = (seq: number, buf = 0) => {
      engine.onRoce(n.id, { enp1s0f0np0: { packet_seq_err: seq, out_of_buffer: buf } })
      engine.evaluate([n])
    }
    read(700)
    advance(30)
    read(709)
    expect(engine.activeCount()).toBe(0)
    advance(30)
    read(712)
    expect(engine.list()[0]).toMatchObject({ ruleId: 'rule-roce-loss', title: 'spark-07 losing RDMA packets', severity: 'warning', timeline: [{ text: 'enp1s0f0np0: 12 sequence errors in 10 min' }] })
    advance(601)
    read(712)
    expect(engine.activeCount()).toBe(0)

    advance(30)
    read(712, 150)
    expect(engine.list()[0]).toMatchObject({ ruleId: 'rule-roce-pressure', status: 'ongoing', timeline: [{ text: 'enp1s0f0np0: 150 messages without a buffer in 10 min' }] })
    engine.resolveById(engine.list()[0].id)
    advance(30)
    read(712, 151)
    expect(engine.activeCount()).toBe(0)
  })

  it('refuses a limit that is unknown, not a number or out of range, and changes nothing', () => {
    const { engine, db } = setup()
    for (const bad of [{ free: 0 }, { free: 65 }, { free: '3' }, { free: NaN }, { free: 0.15 }, { hold: 61 }, { free: 3, hold: -1 }, { nope: 1 }]) {
      expect(() => engine.setLimits('rule-memory', bad as Record<string, unknown>), JSON.stringify(bad)).toThrow()
    }
    expect(() => engine.setLimits('nope', {})).toThrow('Unknown rule')
    expect(db.get('rule-limits:rule-memory')).toBeNull()
    expect(engine.limit('rule-memory', 'free')).toBe(2)
  })

  it('falls back to the default for a stored limit it can no longer read or allow', () => {
    const db = new FleetDb(':memory:')
    db.set('rule-limits:rule-disk', JSON.stringify({ used: 12, hold: 120, gone: 3 }))
    db.set('rule-limits:rule-gpu-temp', 'not json')
    const { engine } = setup(db)
    expect([engine.limit('rule-disk', 'used'), engine.limit('rule-disk', 'hold'), engine.limit('rule-gpu-temp', 'temp')]).toEqual([90, 120, 85])
  })

  it('names every limit in its rule’s condition, with a default inside its range', () => {
    for (const r of RULES) {
      expect([...r.condition.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), r.id).toEqual(r.limits.map((l) => l.key).sort())
      for (const l of r.limits) expect(limitProblem(l, l.default), `${r.id} ${l.key}`).toBeNull()
    }
  })
})
