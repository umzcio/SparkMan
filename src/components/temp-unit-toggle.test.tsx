import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatTemp } from '@/lib/temp'
import { TEMP_UNIT_KEY, setTempUnit, useTempUnit } from '@/lib/use-temp-unit'
import { TempUnitToggle } from './temp-unit-toggle'

afterEach(() => {
  cleanup()
  act(() => setTempUnit('C'))
  localStorage.clear()
  vi.restoreAllMocks()
})

/** a reading somewhere else on the page */
function Reading() {
  const [unit] = useTempUnit()
  return <span data-testid="reading">{formatTemp(64.2, unit)}</span>
}

describe('the °C/°F toggle', () => {
  it('starts in °C', () => {
    localStorage.clear()
    const { result } = renderHook(() => useTempUnit())
    expect(result.current[0]).toBe('C')
  })

  it('switches every reading on the page at once and persists the choice', () => {
    render(
      <>
        <TempUnitToggle />
        <TempUnitToggle labels="long" />
        <Reading />
      </>,
    )
    expect(screen.getByTestId('reading').textContent).toBe('64 °C')
    fireEvent.click(screen.getAllByTestId('temp-unit-f')[0])
    expect(screen.getByTestId('reading').textContent).toBe('148 °F')
    expect(localStorage.getItem(TEMP_UNIT_KEY)).toBe('F')
    // the other toggle (Settings vs the Cooling header) follows too
    expect(screen.getAllByTestId('temp-unit-f')[1].getAttribute('data-state')).toBe('on')
    fireEvent.click(screen.getAllByTestId('temp-unit-c')[1])
    expect(screen.getByTestId('reading').textContent).toBe('64 °C')
    expect(localStorage.getItem(TEMP_UNIT_KEY)).toBe('C')
  })

  it('reads the stored choice back after a reload, and ignores junk', () => {
    localStorage.setItem(TEMP_UNIT_KEY, 'F')
    expect(renderHook(() => useTempUnit()).result.current[0]).toBe('F')
    localStorage.setItem(TEMP_UNIT_KEY, 'kelvin')
    expect(renderHook(() => useTempUnit()).result.current[0]).toBe('C')
  })

  it('follows a change made in another tab', () => {
    const { result } = renderHook(() => useTempUnit())
    act(() => {
      localStorage.setItem(TEMP_UNIT_KEY, 'F')
      window.dispatchEvent(new StorageEvent('storage', { key: TEMP_UNIT_KEY }))
    })
    expect(result.current[0]).toBe('F')
  })

  it('still switches when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const { result } = renderHook(() => useTempUnit())
    act(() => result.current[1]('F'))
    expect(result.current[0]).toBe('F')
  })
})
