import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ClientProvider, type SparkManClient } from '@/api/client'
import type { CoolingPolicy, RackFan } from '@/api/types'
import { DEFAULT_POLICY, DEFAULT_RACK_POLICY } from '@/lib/cooling'
import { setTempUnit } from '@/lib/use-temp-unit'
import { CurveEditor } from './curve-editor'
import { snapTemp, stepTemp } from './curve-geometry'
import { RackFanCard } from './rack-fan-card'

// The curve editors show and edit in the chosen unit; points stay °C. An unedited point must save its exact °C.

afterEach(() => {
  cleanup()
  act(() => setTempUnit('C'))
  localStorage.clear()
})

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const GPU = { min: 30, max: 95 }

function wrap(client: Partial<SparkManClient>) {
  const qc = new QueryClient()
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <ClientProvider client={client as SparkManClient}>{children}</ClientProvider>
    </QueryClientProvider>
  )
}

// temperatures that aren't whole °F (72 °C = 161.6 °F, 81.5 °C = 178.7 °F), so any re-rounding would show
const POLICY: CoolingPolicy = { ...structuredClone(DEFAULT_POLICY), curve: [{ tempC: 45, duty: 25 }, { tempC: 61.3, duty: 40 }, { tempC: 72, duty: 65 }, { tempC: 81.5, duty: 100 }] }

const key = (el: Element, k: string, shiftKey = false) => fireEvent.keyDown(el, { key: k, shiftKey })

describe('curve steps in the chosen unit', () => {
  it('keys step whole °F and land back on the exact °C', () => {
    expect(stepTemp(45, 1, GPU, 'F')).toBe(45.56) // 113 → 114 °F
    expect(stepTemp(stepTemp(45, 1, GPU, 'F'), -1, GPU, 'F')).toBe(45)
    expect(stepTemp(45, 1, GPU, 'C')).toBe(46)
    expect(stepTemp(95, 1, GPU, 'F')).toBe(95) // the axis end
  })
  it('a drag that stays on the same whole degree keeps the exact °C', () => {
    expect(snapTemp(72.1, 72, GPU, 'F')).toBe(72) // 161.78 → 162 °F, where 72 °C already shows
    expect(snapTemp(72.6, 72, GPU, 'F')).toBe(72.78) // 162.68 → 163 °F
    expect(snapTemp(10, 40, GPU, 'F')).toBe(30) // clamped to 86 °F
    expect(snapTemp(72.4, 72, GPU, 'C')).toBe(72)
    expect(snapTemp(72.6, 72, GPU, 'C')).toBe(73)
  })
})

describe('the front fan curve in °F', () => {
  it('shows a °F axis', () => {
    act(() => setTempUnit('F'))
    render(<CurveEditor policy={POLICY} nodes={[]} shelf={1} />, { wrapper: wrap({}) })
    expect(screen.getAllByTestId('curve-temp-tick').map((t) => t.textContent)).toEqual(['100 °F', '125 °F', '150 °F', '175 °F', '200 °F'])
    expect(screen.getAllByTestId('curve-point')[2].getAttribute('aria-valuetext')).toBe('162 °F, 65%')
  })

  it('saves untouched temperatures exactly as they were', async () => {
    act(() => setTempUnit('F'))
    const setCoolingPolicy = vi.fn().mockResolvedValue(undefined)
    render(<CurveEditor policy={POLICY} nodes={[]} shelf={1} />, { wrapper: wrap({ setCoolingPolicy }) })
    const points = screen.getAllByTestId('curve-point')
    // only fan speeds change
    key(points[2], 'ArrowUp')
    key(points[1], 'ArrowDown')
    fireEvent.click(screen.getByTestId('curve-save'))
    await waitFor(() => expect(setCoolingPolicy).toHaveBeenCalled())
    const sent = setCoolingPolicy.mock.calls[0][0] as CoolingPolicy
    expect(sent.curve.map((p) => p.tempC)).toEqual([45, 61.3, 72, 81.5])
    expect(sent.curve.map((p) => p.duty)).toEqual([25, 39, 66, 100])
  })

  it('a point moved and moved back is not an edit', () => {
    act(() => setTempUnit('F'))
    render(<CurveEditor policy={POLICY} nodes={[]} shelf={1} />, { wrapper: wrap({}) })
    const p = () => screen.getAllByTestId('curve-point')[2]
    const save = screen.getByTestId('curve-save')
    expect(save).toHaveProperty('disabled', true)
    key(p(), 'ArrowRight', true)
    expect(p().getAttribute('aria-valuetext')).toBe('167 °F, 65%')
    expect(save).toHaveProperty('disabled', false)
    key(p(), 'ArrowLeft', true)
    expect(p().getAttribute('aria-valuetext')).toBe('162 °F, 65%')
    expect(save).toHaveProperty('disabled', true)
  })

  it('saves a moved point as the exact °C of its whole °F', async () => {
    act(() => setTempUnit('F'))
    const setCoolingPolicy = vi.fn().mockResolvedValue(undefined)
    render(<CurveEditor policy={POLICY} nodes={[]} shelf={1} />, { wrapper: wrap({ setCoolingPolicy }) })
    key(screen.getAllByTestId('curve-point')[0], 'ArrowRight') // 113 → 114 °F
    fireEvent.click(screen.getByTestId('curve-save'))
    await waitFor(() => expect(setCoolingPolicy).toHaveBeenCalled())
    expect((setCoolingPolicy.mock.calls[0][0] as CoolingPolicy).curve.map((p) => p.tempC)).toEqual([45.56, 61.3, 72, 81.5])
  })

  it('still steps whole °C in °C', async () => {
    const setCoolingPolicy = vi.fn().mockResolvedValue(undefined)
    render(<CurveEditor policy={POLICY} nodes={[]} shelf={1} />, { wrapper: wrap({ setCoolingPolicy }) })
    expect(screen.getAllByTestId('curve-temp-tick').map((t) => t.textContent)).toEqual(['30 °C', '45 °C', '60 °C', '75 °C', '90 °C'])
    key(screen.getAllByTestId('curve-point')[0], 'ArrowRight')
    fireEvent.click(screen.getByTestId('curve-save'))
    await waitFor(() => expect(setCoolingPolicy).toHaveBeenCalled())
    expect((setCoolingPolicy.mock.calls[0][0] as CoolingPolicy).curve.map((p) => p.tempC)).toEqual([46, 61.3, 72, 81.5])
  })
})

describe('the rack-air curve in °F', () => {
  const RACK: RackFan = {
    name: 'Rack fan', supported: true, duty: 40, rpm: 1281, maxRpm: 3000, ...structuredClone(DEFAULT_RACK_POLICY), mode: 'temp', reason: { kind: 'temp', value: 27.06 },
    curve: [{ tempC: 25, duty: 30 }, { tempC: 31.2, duty: 45 }, { tempC: 35, duty: 70 }, { tempC: 40, duty: 100 }],
    tempC: 27.06, probeId: '28ff00000000aa01', probeSeen: true, probeLost: false, stalled: false,
  }

  it('reads °F everywhere on the card and saves exact °C', async () => {
    act(() => setTempUnit('F'))
    const setRackFan = vi.fn().mockResolvedValue(undefined)
    render(<RackFanCard rack={RACK} spark={[]} />, { wrapper: wrap({ setRackFan, getCoolingSeries: vi.fn().mockResolvedValue([]) }) })
    expect(screen.getByTestId('rack-temp').textContent).toBe('80.7 °F')
    expect(screen.getByTestId('rack-reason').textContent).toBe('Rack air 80.7 °F')
    expect(screen.getAllByTestId('curve-temp-tick').map((t) => t.textContent)).toEqual(['60 °F', '75 °F', '90 °F', '105 °F', '120 °F'])
    const points = screen.getAllByTestId('curve-point')
    key(points[1], 'ArrowUp') // speed only: 31.2 °C stays 31.2
    key(points[3], 'ArrowRight') // 104 → 105 °F
    fireEvent.click(screen.getByTestId('rack-curve-save'))
    await waitFor(() => expect(setRackFan).toHaveBeenCalled())
    expect(setRackFan.mock.calls[0][0]).toEqual({ curve: [{ tempC: 25, duty: 30 }, { tempC: 31.2, duty: 46 }, { tempC: 35, duty: 70 }, { tempC: 40.56, duty: 100 }] })
  })

  it('switches unit live, without a remount', () => {
    render(<RackFanCard rack={RACK} spark={[]} />, { wrapper: wrap({ getCoolingSeries: vi.fn().mockResolvedValue([]) }) })
    expect(screen.getByTestId('rack-temp').textContent).toBe('27.1 °C')
    act(() => setTempUnit('F'))
    expect(screen.getByTestId('rack-temp').textContent).toBe('80.7 °F')
  })
})
