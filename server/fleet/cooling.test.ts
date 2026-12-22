// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { AlertEngine } from './alerts.ts'
import { CoolingManager, CoolingError, PROBE_LOST_MS, parseReport, type PicoLink, type PicoReport } from './cooling.ts'
import { FleetDb } from './db.ts'

/** A Pico on a fake link: the test plays its reports, the manager's commands are recorded. */
function setup(db = new FleetDb(':memory:')) {
  let t = 1_000_000_000
  const sent: { duty: number[]; rack: number }[] = []
  const commands: Record<string, unknown>[] = []
  const incidents = new Map<string, string | null>()
  const activity: string[] = []
  const alerts = new AlertEngine(db, () => {})
  const link: PicoLink = {
    port: '/dev/fake',
    poll() {},
    send(duty, rack) {
      sent.push({ duty, rack })
    },
    command(msg) {
      commands.push(msg)
    },
    close() {},
  }
  const m = new CoolingManager({
    shelf: 2,
    fanShelf: () => ['a', 'b', 'c'],
    thermal: () => ({ gpuTempC: 50, gpuUtil: 10 }),
    away: () => false,
    activity: (text) => activity.push(text),
    incident: (ruleId, key, _title, detail) => incidents.set(`${ruleId}|${key}`, detail),
    limit: (ruleId, key) => alerts.limit(ruleId, key),
    changed: () => {},
  }, db, { now: () => t, link })
  /** one Pico report then one control step, `n` times a second apart */
  const tick = (rack: PicoReport['rack'] | undefined, n = 1, failsafe = false) => {
    for (let i = 0; i < n; i++) {
      const last = sent.at(-1)
      // like the Pico, it applies the last command (all 100 % in its failsafe)
      const applied = rack ? { rack: { ...rack, duty: failsafe ? 100 : (last?.rack ?? 100) } } : {}
      m.onReport({ rpm: [500, 500, 500], duty: last?.duty ?? [100, 100, 100], fw: rack ? 'sparkman-fan 0.2.0' : 'sparkman-fan 0.1.1', failsafe, ...applied })
      m.step()
      t += 1000
    }
  }
  /** a 0.2 report's rack fields: spinning, with an optional probe reading (tick fills in the duty) */
  const rack = (tempC: number | null = null, rpm = 1300): PicoReport['rack'] => ({ rpm, duty: 0, tempC, probe: tempC === null ? null : '28ff00000000aa01' })
  return { m, db, sent, commands, incidents, activity, alerts, tick, rack, advance: (ms: number) => (t += ms) }
}

describe('parseReport', () => {
  it('reads the rack fields from firmware 0.2 and leaves them out for older firmware', () => {
    expect(parseReport({ rpm: [1, 2, 3], duty: [4, 5, 6], fw: 'sparkman-fan 0.1.1', failsafe: false })).toEqual({ rpm: [1, 2, 3], duty: [4, 5, 6], fw: 'sparkman-fan 0.1.1', failsafe: false })
    expect(parseReport({ rpm: [1, 2, 3], duty: [4, 5, 6], rackRpm: 1281, rackDuty: 40, rackTempC: null, rackProbe: null, fw: 'sparkman-fan 0.2.0', failsafe: false })?.rack).toEqual({ rpm: 1281, duty: 40, tempC: null, probe: null })
    expect(parseReport({ rpm: [], duty: [], rackRpm: 900, rackDuty: 30, rackTempC: 27.06, rackProbe: '28ff' })?.rack).toEqual({ rpm: 900, duty: 30, tempC: 27.06, probe: '28ff' })
    expect(parseReport({ duty: [] })).toBeNull()
  })
})

describe('CoolingManager: the rack fan', () => {
  it('runs fixed at 40 % by default and sends it alongside the front fans', () => {
    const { m, sent, tick, rack } = setup()
    tick(rack(), 3)
    expect(sent.at(-1)).toMatchObject({ rack: 40 })
    expect(sent.at(-1)!.duty).toHaveLength(3)
    const s = m.state()
    expect(s.fans).toHaveLength(3)
    expect(s.rack).toMatchObject({ name: 'Rack fan', supported: true, mode: 'fixed', fixedDuty: 40, duty: 40, rpm: 1300, tempC: null, probeSeen: false, probeLost: false, stalled: false, reason: { kind: 'fixed' } })
  })

  it('shows old firmware as needing 0.2, raises nothing and leaves the front fans alone', () => {
    const { m, incidents, tick } = setup()
    tick(undefined, 30)
    const s = m.state()
    expect(s.rack).toMatchObject({ supported: false, duty: null, rpm: null, reason: { kind: 'firmware' }, stalled: false, probeLost: false })
    expect(s.fans.map((f) => f.rpm)).toEqual([500, 500, 500])
    expect(incidents.get('rule-fan-stall|rack')).toBeNull()
    expect(incidents.get('rule-rack-probe|rack')).toBeNull()
  })

  it('keeps an edited fixed speed across a restart', () => {
    const { m, db, tick, rack, activity } = setup()
    tick(rack())
    m.setRack({ fixedDuty: 55 })
    expect(activity).toContain('Rack fan fixed at 55%')
    const again = setup(db)
    again.tick(again.rack())
    expect(again.sent.at(-1)!.rack).toBe(55)
    expect(again.m.state().rack.fixedDuty).toBe(55)
  })

  it('refuses temp mode until a probe has reported, and bad settings always', () => {
    const { m, tick, rack } = setup()
    tick(rack())
    expect(() => m.setRack({ mode: 'temp' })).toThrow(CoolingError)
    expect(() => m.setRack({ fixedDuty: 120 })).toThrow('0–100')
    expect(() => m.setRack({ curve: [{ tempC: 70, duty: 50 }, { tempC: 80, duty: 60 }] })).toThrow('15–50 °C')
    expect(m.state().rack.mode).toBe('fixed')
  })

  it('follows the probe on its own curve in temp mode, not the node temperatures', () => {
    const { m, sent, tick, rack } = setup()
    tick(rack(25), 2)
    expect(m.state().rack).toMatchObject({ probeSeen: true, probeId: '28ff00000000aa01', tempC: 25 })
    m.setRack({ mode: 'temp' })
    tick(rack(35), 2)
    // default rack curve: 35 °C → 70 %; the nodes all sit at 50 °C, which the rack fan ignores
    expect(sent.at(-1)!.rack).toBe(70)
    expect(m.state().rack.reason).toEqual({ kind: 'temp', value: 35 })
  })

  it('in temp mode, runs 100 % and alerts when the probe stops reporting, and recovers when it returns', () => {
    const { m, sent, incidents, tick, rack } = setup()
    tick(rack(30), 2)
    m.setRack({ mode: 'temp' })
    tick(rack(30), 2)
    expect(sent.at(-1)!.rack).toBe(45)
    tick(rack(null), PROBE_LOST_MS / 1000 + 1)
    expect(sent.at(-1)!.rack).toBe(100)
    expect(m.state().rack).toMatchObject({ probeLost: true, reason: { kind: 'probe-lost' }, probeId: '28ff00000000aa01' })
    expect(incidents.get('rule-rack-probe|rack')).toMatch(/runs at 100 %/)
    tick(rack(30), 1)
    expect(incidents.get('rule-rack-probe|rack')).toBeNull()
    expect(m.state().rack.probeLost).toBe(false)
  })

  it('holds its speed through a short gap in readings', () => {
    const { m, sent, incidents, tick, rack } = setup()
    tick(rack(30), 2)
    m.setRack({ mode: 'temp' })
    tick(rack(30), 2)
    tick(rack(null), PROBE_LOST_MS / 1000 - 2)
    expect(sent.at(-1)!.rack).toBe(45)
    expect(incidents.get('rule-rack-probe|rack')).toBeNull()
  })

  it('in fixed mode, alerts on a lost probe once one was seen but keeps the fixed speed', () => {
    const { m, sent, incidents, tick, rack } = setup()
    tick(rack(null), PROBE_LOST_MS / 1000 + 2)
    expect(incidents.get('rule-rack-probe|rack')).toBeNull()
    tick(rack(28), 2)
    tick(rack(null), PROBE_LOST_MS / 1000 + 1)
    expect(incidents.get('rule-rack-probe|rack')).toMatch(/fixed 40 %/)
    expect(sent.at(-1)!.rack).toBe(40)
    expect(m.state().rack.reason.kind).toBe('fixed')
  })

  it('flags a stall by the front fans’ rule: ≥ 20 % and ~0 RPM for 15 s', () => {
    const { m, incidents, tick, rack } = setup()
    // each tick steps, then moves on a second: 14 ticks = 14 s of 0 RPM by the time state() is read
    tick(rack(null, 0), 14)
    expect(m.state().rack.stalled).toBe(false)
    expect(incidents.get('rule-fan-stall|rack')).toBeNull()
    tick(rack(null, 0), 2)
    expect(m.state().rack.stalled).toBe(true)
    expect(incidents.get('rule-fan-stall|rack')).toMatch(/0 RPM at 40%/)
    tick(rack(null, 1281), 1)
    expect(incidents.get('rule-fan-stall|rack')).toBeNull()
  })

  it('waits as long as the stall alert’s limits say, and drops the badge with them', () => {
    const { m, incidents, alerts, tick, rack } = setup()
    alerts.setLimits('rule-fan-stall', { hold: 60 })
    tick(rack(null, 0), 40)
    expect(m.state().rack.stalled).toBe(false)
    expect(incidents.get('rule-fan-stall|rack')).toBeNull()
    tick(rack(null, 0), 25)
    expect(m.state().rack.stalled).toBe(true)
    expect(incidents.get('rule-fan-stall|rack')).toMatch(/0 RPM/)
    // it is driven at 40 %, so a limit above that leaves it alone
    alerts.setLimits('rule-fan-stall', { duty: 50 })
    tick(rack(null, 0), 1)
    expect(m.state().rack.stalled).toBe(false)
  })

  it('a longer probe alert never delays the rack fan’s own 100 %', () => {
    const { m, sent, incidents, alerts, tick, rack } = setup()
    alerts.setLimits('rule-rack-probe', { hold: 120 })
    tick(rack(25), 3)
    m.setRack({ mode: 'temp' })
    tick(rack(25), 3)
    tick(rack(null), PROBE_LOST_MS / 1000 + 5)
    expect(sent.at(-1)!.rack).toBe(100)
    expect(incidents.get('rule-rack-probe|rack')).toBeNull()
    tick(rack(null), 120)
    expect(incidents.get('rule-rack-probe|rack')).toMatch(/runs at 100 %/)
  })

  it('does not call a fan set below 20 % stalled', () => {
    const { m, incidents, tick, rack } = setup()
    tick(rack())
    m.setRack({ fixedDuty: 10 })
    tick(rack(null, 0), 20)
    expect(m.state().rack.stalled).toBe(false)
    expect(incidents.get('rule-fan-stall|rack')).toBeNull()
  })

  it('shows 100 % in the Pico’s failsafe', () => {
    const { m, tick } = setup()
    tick({ rpm: 2990, duty: 100, tempC: null, probe: null }, 2, true)
    expect(m.state().rack).toMatchObject({ duty: 100, reason: { kind: 'failsafe' } })
  })

  it('runs the tach test on the rack channel', () => {
    const { m, commands, tick, rack } = setup()
    tick(rack())
    m.tachTest('rack', 20)
    expect(commands.at(-1)).toEqual({ cmd: 'tach-test', ch: 3, s: 20 })
  })
})

describe('CoolingManager: history in the fleet db', () => {
  it('keeps its history across a restart: a new manager on the same db serves the old points', () => {
    const first = setup()
    first.tick(first.rack(24), 20)
    const again = setup(first.db)
    const s = again.m.series('15m')
    expect(s.length).toBeGreaterThan(0)
    expect(s.some((p) => p.rack?.tempC === 24 && p.duty['fan-1'] !== undefined)).toBe(true)
  })

  it('writes every second tick (the node metrics’ 2 s cadence)', () => {
    const { db, tick, rack } = setup()
    tick(rack(), 10)
    const n = (db.db.prepare("SELECT count(*) AS n FROM cooling_samples WHERE fan = 'fan-1'").get() as { n: number }).n
    expect(n).toBe(5)
  })

  it('keeps driving the fans when a db write throws, and logs it once a minute', () => {
    const db = new FleetDb(':memory:')
    db.addCoolingPoint = () => {
      throw new Error('disk full')
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { m, sent, tick, rack } = setup(db)
    tick(rack(), 20)
    expect(sent).toHaveLength(20)
    expect(m.state().rack).toMatchObject({ duty: 40, rpm: 1300 })
    expect(warn.mock.calls.filter(([msg]) => String(msg).includes('disk full'))).toHaveLength(1)
    warn.mockRestore()
  })
})
