import { expect, it } from 'vitest'
import { allOf, clockOf, dayName, newDays } from './when'

const at = (d: number, h = 12, m = 5, month = 11, year = 2026) => new Date(year, month, d, h, m, 9).getTime()
const now = at(24, 20, 27)

it('says the time and the day as somebody reads them', () => {
  expect(clockOf(now)).toBe('8:27 PM')
  expect(clockOf(at(24, 0, 3))).toBe('12:03 AM')
  expect(allOf(now)).toBe('Thursday, December 24, 2026 at 8:27:09 PM')
  expect(dayName(at(24, 0, 0), now)).toBe('Today')
  expect(dayName(at(23, 23, 59), now)).toBe('Yesterday')
  expect(dayName(at(20), now)).toBe('Sunday, December 20')
  expect(dayName(at(20, 9, 0, 11, 2025), now)).toBe('Saturday, December 20, 2025')
  expect(dayName(at(31, 9, 0, 11, 2025), at(1, 9, 0, 0, 2026))).toBe('Yesterday')
})

it('a line comes where the day changes, and none in front of a conversation from today', () => {
  expect([...newDays([at(24, 9), undefined, at(24, 10)], now)]).toEqual([])
  expect([...newDays([undefined, at(22), at(22, 13), at(23), undefined, at(24, 0, 0), now], now)]).toEqual([1, 3, 5])
  expect([...newDays([], now)]).toEqual([])
})
