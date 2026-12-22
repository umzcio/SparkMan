// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AlertEngine } from './alerts.ts'
import { FleetDb } from './db.ts'
import { NetworkManager } from './network.ts'
import type { SwitchConfig, SwitchReading } from './switches.ts'

const POLL_S = 15

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** One switch whose polls the test fails or answers. */
function setup() {
  const db = new FleetDb(':memory:')
  const alerts = new AlertEngine(db, () => {})
  const incidents = new Map<string, string | null>()
  const sw = { up: true }
  const cfg = { id: 'sw-1', name: 'LAN switch', host: '10.0.0.2' } as SwitchConfig
  const m = new NetworkManager({
    nodes: () => [],
    incident: (ruleId, key, _title, detail) => void incidents.set(`${ruleId}|${key}`, detail),
    limit: (ruleId, key) => alerts.limit(ruleId, key),
    changed: () => {},
  }, [cfg], {
    db,
    reader: () => ({
      read: async () => {
        if (!sw.up) throw new Error('timed out')
        return { model: 'X', firmware: '1', serial: 'S', uptimeS: 1, macs: [], health: [], ports: [], fdb: new Map(), lldp: new Map() } satisfies SwitchReading
      },
      close: () => {},
    }),
  })
  const poll = (n = 1) => vi.advanceTimersByTimeAsync(n * POLL_S * 1000)
  return { m, alerts, sw, poll, down: () => incidents.get('rule-switch-down|sw-1') ?? null }
}

describe('NetworkManager alerts', () => {
  it('reports a switch once it has missed as many polls as the rule’s limit', async () => {
    const { m, alerts, sw, poll, down } = setup()
    m.start()
    await poll(2)
    expect(down()).toBeNull()
    sw.up = false
    await poll()
    expect(down()).toBeNull()
    await poll()
    expect(down()).toMatch(/has not answered 2 polls in a row: timed out/)
    alerts.setLimits('rule-switch-down', { polls: 5 })
    await poll()
    expect(down()).toBeNull()
    await poll(2)
    expect(down()).toMatch(/5 polls/)
    sw.up = true
    await poll()
    expect(down()).toBeNull()
    m.stop()
  })
})
