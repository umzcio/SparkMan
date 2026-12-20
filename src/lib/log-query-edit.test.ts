import { describe, expect, it } from 'vitest'
import { logFilterState, toggleLogFilter, tokenAt } from './log-query'

describe('toggleLogFilter', () => {
  it('adds, removes on a second click, and flips between include and exclude', () => {
    expect(toggleLogFilter('', 'host', 'spark-01')).toBe('host:spark-01')
    expect(toggleLogFilter('host:spark-01 boom', 'host', 'spark-01')).toBe('boom')
    expect(toggleLogFilter('host:spark-01', 'host', 'spark-01', true)).toBe('-host:spark-01')
    expect(toggleLogFilter('-host:spark-01 level:error', 'host', 'spark-01')).toBe('level:error host:spark-01')
    expect(toggleLogFilter('"two words"', 'service', 'my svc')).toBe('"two words" service:"my svc"')
    expect(toggleLogFilter('service:"my svc"', 'service', 'my svc')).toBe('')
  })
  it('reports the state of a value case-insensitively', () => {
    expect(logFilterState('HOST:Spark-01', 'host', 'spark-01')).toBe('include')
    expect(logFilterState('-level:warn', 'level', 'warn')).toBe('exclude')
    expect(logFilterState('level:warn', 'level', 'error')).toBeNull()
  })
})

describe('tokenAt', () => {
  it('finds the token around the caret', () => {
    expect(tokenAt('level:error host:sp', 19)).toEqual({ start: 12, end: 19, text: 'host:sp' })
    expect(tokenAt('a  b', 2)).toEqual({ start: 2, end: 2, text: '' })
  })
})
