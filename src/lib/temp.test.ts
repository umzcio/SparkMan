import { describe, expect, it } from 'vitest'
import { cToF, curveTempFromDisplay, curveTempToDisplay, fToC, formatInUnit, formatTemp, fromUnit, tempValue, toUnit } from './temp'

/** every whole degree of `unit` in [lo, hi] goes to °C and back to the same whole degree */
function roundTrips(lo: number, hi: number, fromDisplay: (d: number) => number, toDisplay: (c: number) => number): number[] {
  const bad: number[] = []
  for (let d = lo; d <= hi; d++) if (toDisplay(fromDisplay(d)) !== d) bad.push(d)
  return bad
}

describe('temperature conversion', () => {
  it('converts the fixed points', () => {
    expect(cToF(0)).toBe(32)
    expect(cToF(100)).toBe(212)
    expect(cToF(-40)).toBe(-40)
    expect(cToF(37)).toBeCloseTo(98.6, 10)
    expect(fToC(212)).toBe(100)
    expect(fToC(50)).toBe(10)
    expect(toUnit(30, 'C')).toBe(30)
    expect(toUnit(30, 'F')).toBe(86)
    expect(fromUnit(86, 'F')).toBe(30)
    expect(fromUnit(86, 'C')).toBe(86)
  })

  it('formats like today in °C and rounds the same way in °F', () => {
    expect(formatTemp(64.2)).toBe('64 °C')
    expect(formatTemp(64.2, 'C')).toBe('64 °C')
    expect(formatTemp(64.2, 'F')).toBe('148 °F') // 147.56
    expect(formatTemp(27.06, 'C', { digits: 1 })).toBe('27.1 °C')
    expect(formatTemp(27.06, 'F', { digits: 1 })).toBe('80.7 °F') // 80.708
    expect(formatTemp(45, 'F', { tight: true })).toBe('113°F')
    expect(formatTemp(45.25, 'C', { digits: 2, tight: true })).toBe('45.25°C')
    expect(formatTemp(null, 'F')).toBe('—')
    expect(formatTemp(undefined)).toBe('—')
    expect(formatTemp(Number.NaN, 'F')).toBe('—')
    expect(formatTemp(-0.2)).toBe('0 °C')
    expect(tempValue(72, 'F')).toBe(162)
    expect(formatInUnit(161.6, 'F')).toBe('162 °F')
    expect(formatInUnit(null, 'F')).toBe('—')
  })

  it('takes every whole °F of both curve ranges to °C and back without drift', () => {
    // the GPU curve (30–95 °C) and the rack-air curve (15–50 °C), in °F
    expect(roundTrips(59, 203, (d) => curveTempFromDisplay(d, 'F'), (c) => curveTempToDisplay(c, 'F'))).toEqual([])
    expect(roundTrips(15, 95, (d) => curveTempFromDisplay(d, 'C'), (c) => curveTempToDisplay(c, 'C'))).toEqual([])
    // whole °C that are whole °F come back exact
    for (const c of [15, 25, 30, 45, 60, 95]) expect(curveTempFromDisplay(curveTempToDisplay(c, 'F'), 'F')).toBe(c)
    expect(curveTempFromDisplay(114, 'F')).toBe(45.56)
  })

  it('negative control: a converter that snaps to whole °C is caught as drift', () => {
    const lossy = (d: number) => Math.round(fToC(d))
    expect(roundTrips(59, 203, lossy, (c) => curveTempToDisplay(c, 'F')).length).toBeGreaterThan(0)
  })
})
