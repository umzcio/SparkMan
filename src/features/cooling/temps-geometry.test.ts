import { describe, expect, it } from 'vitest'
import { abovePath, averageLine, linePath, scaleTicks, tempScale } from './temps-geometry'

const y = (c: number) => 100 - c

describe('temperature charts', () => {
  it('averages the nodes that reported at each step', () => {
    expect(averageLine([[60, 70, null], [40, null, null]])).toEqual([50, 70, null])
    expect(averageLine([])).toEqual([])
  })

  it('keeps one scale, 30 to 90 °C, and widens it only for readings outside', () => {
    expect(tempScale([[45, 80], [null, 61]])).toMatchObject({ min: 30, max: 90 })
    expect(tempScale([[24, 96.2]])).toMatchObject({ min: 20, max: 100 })
    expect(tempScale([]).y(60)).toBe(50)
  })

  it('draws grid lines at round numbers of the unit on screen', () => {
    expect(scaleTicks(tempScale([]), 'C').map((t) => t.label)).toEqual(['40°', '60°', '80°'])
    const f = scaleTicks(tempScale([]), 'F')
    expect(f.map((t) => t.label)).toEqual(['120°', '160°'])
    expect(f[0].c).toBeCloseTo(48.9, 1)
  })

  it('breaks a line at its gaps and keeps a lone reading as a dot', () => {
    expect(linePath([60, 61, null, 70, null], y)).toBe('M0,40h0L1,39M3,30h0')
  })

  it('shades only where a line runs above the other, up to where they cross', () => {
    // above for a step, then crossing halfway to the next
    expect(abovePath([70, 70, 50], [60, 60, 60], y)).toBe('M0,30L1,30L1.5,40L1.5,40L1,40L0,40Z')
    // below all along: nothing
    expect(abovePath([50, 50], [60, 60], y)).toBe('')
    // a gap ends one area and the next reading starts another
    expect(abovePath([70, 70, null, 70, 70], [60, 60, 60, 60, 60], y).match(/M/g)).toHaveLength(2)
  })
})
