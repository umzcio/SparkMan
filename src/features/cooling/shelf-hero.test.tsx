import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { CoolingState, RackFan } from '@/api/types'
import { Simulator } from '@/api/mock/simulator'
import { DEFAULT_POLICY, DEFAULT_RACK_POLICY } from '@/lib/cooling'
import { formatTemp } from '@/lib/temp'
import { setTempUnit } from '@/lib/use-temp-unit'
import { ShelfHero } from './shelf-hero'

afterEach(() => {
  cleanup()
  act(() => setTempUnit('C'))
  localStorage.clear()
})

const RACK: RackFan = {
  name: 'Rack fan', supported: true, duty: 37, rpm: 1260, maxRpm: 3000, ...structuredClone(DEFAULT_RACK_POLICY), mode: 'temp', reason: { kind: 'temp', value: 23.9 },
  tempC: 23.9, probeId: '282a000000000001', probeSeen: true, probeLost: false, stalled: false,
}
const state = (rack: RackFan): CoolingState => ({
  controller: { connected: true, port: '/dev/ttyACM0', firmware: 'sparkman-fan 0.2.0', lastHeartbeatAt: 0, watchdogMs: 10_000, failsafe: false },
  fans: [1, 2, 3].map((i) => ({ id: `fan-${i}`, name: `Fan ${i}`, nodeIds: [], duty: 25, rpm: 500, mode: 'auto', manualDuty: null, reason: { kind: 'idle' }, stalled: false })),
  policy: DEFAULT_POLICY, maxRpm: 1850, shelf: 1, rack,
})

describe('ShelfHero: the rack fan', () => {
  it('draws the rack fan on the roof as four fans, apart from the three zone fans, with the probe reading', () => {
    render(<ShelfHero cooling={state(RACK)} nodes={[]} />)
    expect(screen.getAllByTestId('hero-fan')).toHaveLength(3)
    const roof = screen.getByTestId('hero-rack-fan')
    expect(roof.querySelectorAll('svg')).toHaveLength(4)
    expect(roof.dataset.spinning).toBe('true')
    expect(screen.getByTestId('hero-rack-reading').textContent).toBe('37% · 1,260 rpm')
    expect(screen.getByTestId('hero-rack-air').textContent).toContain('rack air 23.9 °C')
  })

  it('marks a lost probe and old firmware', () => {
    render(<ShelfHero cooling={state({ ...RACK, supported: false, duty: null, rpm: null, tempC: null, probeLost: true })} nodes={[]} />)
    expect(screen.getByTestId('hero-rack-reading').textContent).toBe('needs firmware 0.2')
    expect(screen.getByTestId('hero-rack-fan').dataset.spinning).toBe('false')
    expect(screen.getByTestId('hero-rack-air').textContent).toContain('probe lost')
  })
})

describe('ShelfHero in °F', () => {
  it('shows each box and the rack air in °F, live', () => {
    const nodes = new Simulator({ seed: 1729, now: () => 1_700_000_000_000 }).getNodes()
    const shelf = nodes.filter((n) => n.rack.shelf === 1 && n.live)
    render(<ShelfHero cooling={state(RACK)} nodes={nodes} />)
    expect(screen.getByTestId('hero-rack-air').textContent).toContain('rack air 23.9 °C')
    act(() => setTempUnit('F'))
    expect(screen.getByTestId('hero-rack-air').textContent).toContain('rack air 75.0 °F')
    const temps = screen.getAllByTestId('hero-temp').map((t) => t.textContent)
    expect(shelf.length).toBeGreaterThan(0)
    for (const n of shelf) expect(temps).toContain(formatTemp(n.live!.gpuTempC, 'F'))
    expect(temps.some((t) => t?.endsWith('°C'))).toBe(false)
  })
})
