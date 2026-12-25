import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClientProvider, type SparkManClient } from '@/api/client'
import type { FleetNode, FleetTemps, NodeTemps } from '@/api/types'
import { setTempUnit } from '@/lib/use-temp-unit'
import { NodeTempsCard } from './node-temps'

afterEach(() => {
  cleanup()
  act(() => setTempUnit('C'))
  localStorage.clear()
})

const node = (id: string, shelf: number, slot: number, temp: number | null): FleetNode =>
  ({ id, rack: { shelf, slot }, status: temp === null ? 'offline' : 'online', live: temp === null ? null : { gpuTempC: temp } }) as FleetNode
const line = (id: string, steps: (number | null)[], avg: number | null, high: number | null, powerW: number | null): NodeTemps => ({ id, steps, avg, high, powerW })

const T0 = new Date(2026, 9, 8, 15, 0, 0).getTime()
const TEMPS: FleetTemps = {
  t: [0, 1, 2].map((i) => T0 + i * 720_000),
  nodes: [line('spark-01', [70, 80, 75], 75, 86, 57.4), line('spark-02', [50, 60, 55], 55, 61, 33), line('spark-03', [null, null, null], null, null, null)],
}
// not in rack order
const NODES = [node('spark-03', 2, 1, null), node('spark-02', 1, 2, 56), node('spark-01', 1, 1, 76)]

let queries: QueryClient
async function show(temps: FleetTemps = TEMPS) {
  queries = new QueryClient()
  const client = { getTemperatures: vi.fn().mockResolvedValue(temps) }
  const root = createRootRoute()
  const routes = [
    createRoute({ getParentRoute: () => root, path: '/', component: () => <NodeTempsCard nodes={NODES} fanShelf={2} /> }),
    createRoute({ getParentRoute: () => root, path: '/nodes/$nodeId' }),
  ]
  const router = createRouter({ routeTree: root.addChildren(routes), history: createMemoryHistory() })
  render(
    <QueryClientProvider client={queries}>
      <ClientProvider client={client as unknown as SparkManClient}>
        <RouterProvider router={router as never} />
      </ClientProvider>
    </QueryClientProvider>,
  )
  await screen.findAllByTestId('temp-tile')
  return client
}
const tile = (id: string) => within(screen.getAllByTestId('temp-tile').find((t) => t.dataset.node === id)!)
const facts = (id: string) => [...tile(id).getByTestId('tile-facts').children].map((c) => c.textContent)

describe('NodeTempsCard', () => {
  it('lays the nodes out as in the rack, each with its reading now and its range', async () => {
    const client = await show()
    expect(client.getTemperatures).toHaveBeenCalledWith('24h')
    expect(screen.getAllByTestId('temp-tile').map((t) => t.dataset.node)).toEqual(['spark-01', 'spark-02', 'spark-03'])
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Shelf 1', 'Shelf 2 · front fans'])
    expect(tile('spark-01').getByTestId('tile-temp').textContent).toBe('76 °C')
    expect(facts('spark-01')).toEqual(['avg 75°', 'high 86°', '57 W'])
    expect(screen.getByTestId('hottest-node').textContent).toBe('spark-01 ran hottest over the last 24 hours: 75 °C on average, 65 °C across all nodes.')
    expect(tile('spark-01').getByRole('link').getAttribute('href')).toBe('/nodes/spark-01?range=24h')
  })

  it('says a node is offline instead of showing a temperature', async () => {
    await show()
    expect(tile('spark-03').getByTestId('tile-temp').textContent).toBe('Offline')
    expect(facts('spark-03')).toEqual(['avg —', 'high —', '—'])
  })

  it('reads every chart at the moment under the pointer', async () => {
    await show()
    const chart = tile('spark-02').getByTestId('temp-chart')
    chart.getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect
    fireEvent.pointerMove(chart, { clientX: 205 })
    expect(screen.getAllByTestId('temp-cursor')).toHaveLength(3)
    expect(tile('spark-01').getByTestId('tile-temp').textContent).toBe('80 °C')
    expect(tile('spark-02').getByTestId('tile-temp').textContent).toBe('60 °C')
    expect(tile('spark-03').getByTestId('tile-temp').textContent).toBe('—')
    expect(facts('spark-01')).toEqual(['Oct 8, 15:12', 'all 70°'])
    fireEvent.pointerLeave(chart)
    expect(screen.queryByTestId('temp-cursor')).toBeNull()
    expect(tile('spark-01').getByTestId('tile-temp').textContent).toBe('76 °C')
  })

  it('keeps the moment a finger tapped until a tap elsewhere, and reads nothing while it scrolls past', async () => {
    await show()
    const chart = tile('spark-02').getByTestId('temp-chart')
    chart.getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect
    fireEvent.pointerMove(chart, { clientX: 205, pointerType: 'touch' })
    expect(screen.queryByTestId('temp-cursor')).toBeNull()
    fireEvent.click(chart, { clientX: 105 })
    fireEvent.pointerLeave(chart, { pointerType: 'touch' })
    expect(tile('spark-01').getByTestId('tile-temp').textContent).toBe('70 °C')
    fireEvent.pointerMove(chart, { clientX: 300, pointerType: 'touch' })
    expect(tile('spark-01').getByTestId('tile-temp').textContent).toBe('75 °C')
    fireEvent.click(document.body)
    expect(screen.queryByTestId('temp-cursor')).toBeNull()
  })

  it('stays at the same moment when new readings arrive, until it leaves the range', async () => {
    const client = await show()
    const later = (by: number): FleetTemps => ({ t: TEMPS.t.map((t) => t + by * 720_000), nodes: TEMPS.nodes.map((n) => ({ ...n, steps: [...n.steps.slice(by), ...Array.from({ length: by }, () => 40)] })) })
    const chart = tile('spark-02').getByTestId('temp-chart')
    chart.getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect
    fireEvent.click(chart, { clientX: 200 })
    const read = () => [tile('spark-01').getByTestId('tile-temp').textContent, facts('spark-01')[0]]
    expect(read()).toEqual(['80 °C', 'Oct 8, 15:12'])
    client.getTemperatures.mockResolvedValue(later(1))
    await act(() => queries.invalidateQueries())
    expect(read()).toEqual(['80 °C', 'Oct 8, 15:12'])
    client.getTemperatures.mockResolvedValue(later(2))
    await act(() => queries.invalidateQueries())
    // the new readings are drawn a moment after they are there
    await waitFor(() => expect(read()).toEqual(['76 °C', 'avg 75°']))
  })

  it('follows the unit on screen', async () => {
    await show()
    act(() => setTempUnit('F'))
    expect(tile('spark-01').getByTestId('tile-temp').textContent).toBe('169 °F')
    expect(facts('spark-01')).toEqual(['avg 167°', 'high 187°', '57 W'])
    expect(screen.getByTestId('hottest-node').textContent).toContain('167 °F on average, 149 °F across all nodes')
  })

  it('compares nothing while fewer than two nodes have readings', async () => {
    await show({ ...TEMPS, nodes: [TEMPS.nodes[0], TEMPS.nodes[2]] })
    expect(screen.queryByTestId('hottest-node')).toBeNull()
  })
})
