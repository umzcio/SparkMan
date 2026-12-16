import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { CoolingState, RackFan } from '@/api/types'
import { DEFAULT_POLICY, DEFAULT_RACK_POLICY } from '@/lib/cooling'
import { ShelfHero } from './shelf-hero'

afterEach(cleanup)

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
