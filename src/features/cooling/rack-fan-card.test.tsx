import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ClientProvider, type SparkManClient } from '@/api/client'
import type { RackFan } from '@/api/types'
import { DEFAULT_RACK_POLICY } from '@/lib/cooling'
import { RackFanCard } from './rack-fan-card'

afterEach(cleanup)

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const RACK: RackFan = {
  name: 'Rack fan', supported: true, duty: 40, rpm: 1281, maxRpm: 3000, ...structuredClone(DEFAULT_RACK_POLICY), reason: { kind: 'fixed' },
  tempC: null, probeId: null, probeSeen: false, probeLost: false, stalled: false,
}

const series = [{ t: 1_000, duty: {}, rpm: {}, zoneTempC: {}, rack: { duty: 37, rpm: 1260, tempC: 23.9 } }]

function renderCard(rack: RackFan, client: Partial<SparkManClient> = {}) {
  client = { getCoolingSeries: vi.fn().mockResolvedValue(series), ...client }
  const qc = new QueryClient()
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <ClientProvider client={client as SparkManClient}>{children}</ClientProvider>
    </QueryClientProvider>
  )
  render(<RackFanCard rack={rack} spark={[]} />, { wrapper: wrap })
}

describe('RackFanCard', () => {
  it('shows its speed, the fixed mode and no probe yet, with temp mode locked', () => {
    renderCard(RACK)
    expect(screen.getByTestId('rack-duty').textContent).toBe('40%')
    expect(screen.getByTestId('rack-rpm').textContent).toContain('1,281')
    expect(screen.getByTestId('rack-reason').textContent).toBe('Fixed at 40%')
    expect(screen.getByTestId('rack-temp').textContent).toBe('no probe yet')
    expect(screen.getByTestId('rack-mode-temp')).toHaveProperty('disabled', true)
    expect(screen.queryByTestId('rack-curve')).toBeNull()
  })

  it('says it needs firmware 0.2 and locks its controls on old firmware', () => {
    renderCard({ ...RACK, supported: false, duty: null, rpm: null, reason: { kind: 'firmware' } })
    expect(screen.getByText('Needs firmware 0.2')).toBeTruthy()
    expect(screen.getByTestId('rack-duty').textContent).toBe('—')
    expect(screen.getByRole('slider', { name: 'Rack fan fixed speed' }).getAttribute('data-disabled')).not.toBeNull()
  })

  it('shows the reading and the curve editor in temp mode', () => {
    renderCard({ ...RACK, mode: 'temp', tempC: 27.06, probeId: '28ff00000000aa01', probeSeen: true, reason: { kind: 'temp', value: 27.06 } })
    expect(screen.getByTestId('rack-temp').textContent).toBe('27.1 °C')
    expect(screen.getByText('DS18B20 28ff00000000aa01')).toBeTruthy()
    expect(screen.getByTestId('rack-curve')).toBeTruthy()
    expect(screen.getAllByTestId('curve-point')).toHaveLength(4)
    expect(screen.getByText('Follows the rack-air curve below.')).toBeTruthy()
  })

  it('shows its hardware, and the rack-air history once readings exist', async () => {
    renderCard({ ...RACK, tempC: 23.9, probeId: '28ff00000000aa01', probeSeen: true })
    expect(screen.getByText('4 × 120 mm · roof')).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('rack-air-chart')).toBeTruthy())
  })

  it('says so when the range holds no rack-air readings', async () => {
    renderCard(RACK, { getCoolingSeries: vi.fn().mockResolvedValue([{ t: 1_000, duty: {}, rpm: {}, zoneTempC: {} }]) })
    await waitFor(() => expect(screen.getByText('No rack-air readings in this range')).toBeTruthy())
  })

  it('switches to temp mode through the API once a probe has reported', async () => {
    const setRackFan = vi.fn().mockResolvedValue(undefined)
    renderCard({ ...RACK, probeSeen: true, probeId: '28ff00000000aa01', tempC: 26 }, { setRackFan })
    fireEvent.click(screen.getByTestId('rack-mode-temp'))
    await waitFor(() => expect(setRackFan).toHaveBeenCalledWith({ mode: 'temp' }))
  })
})
