import { describe, expect, it } from 'vitest'
import type { AlertLimit } from '@/api/types'
import { conditionParts, formatLimit, limitFromText, limitProblem, limitText } from './alert-limits'

const limit = (over: Partial<AlertLimit>): AlertLimit => ({ key: 'x', label: 'X', unit: 's', value: 10, default: 10, min: 0, max: 100, step: 1, ...over })

describe('alert limits', () => {
  it('shows a value with its unit, temperatures in the operator’s', () => {
    expect(formatLimit({ unit: '°C' }, 85)).toBe('85 °C')
    expect(formatLimit({ unit: '°C' }, 85, 'F')).toBe('185 °F')
    expect(formatLimit({ unit: '%' }, 90)).toBe('90%')
    expect(formatLimit({ unit: 'min' }, 2.5)).toBe('2.5 min')
    expect(formatLimit({ unit: 'polls' }, 1)).toBe('1 poll')
    expect(formatLimit({ unit: 'polls' }, 2)).toBe('2 polls')
  })

  it('cuts a condition at its limits', () => {
    const l = limit({ key: 'hold' })
    expect(conditionParts({ condition: 'down for {hold} (say)', limits: [l] })).toEqual(['down for ', l, ' (say)'])
    expect(conditionParts({ condition: 'no numbers', limits: [] })).toEqual(['no numbers'])
  })

  it('takes a temperature typed in °F, and gives back the same whole °F', () => {
    const t = limit({ unit: '°C', min: 50, max: 105 })
    const c = limitFromText(t, '190', 'F')
    expect(c).toBeCloseTo(87.78, 2)
    expect(limitProblem(t, c, 'F')).toBeNull()
    expect(limitText(t, c, 'F')).toBe('190')
    expect(limitProblem(t, limitFromText(t, '300', 'F'), 'F')).toBe('Enter a whole number from 122 to 221.')
  })

  it('checks the range and the step', () => {
    const gb = limit({ unit: 'GB', min: 0.1, max: 64, step: 0.1 })
    for (const ok of [0.1, 0.3, 2, 63.9]) expect(limitProblem(gb, ok), String(ok)).toBeNull()
    for (const bad of [0, 0.05, 1.25, 65, NaN]) expect(limitProblem(gb, bad), String(bad)).toBe('Enter a number from 0.1 to 64, in steps of 0.1.')
    expect(limitProblem(limit({}), 1.5)).toBe('Enter a whole number from 0 to 100.')
    expect(limitFromText(limit({}), '', 'C')).toBeNaN()
    expect(limitFromText(limit({}), 'abc', 'C')).toBeNaN()
  })
})
