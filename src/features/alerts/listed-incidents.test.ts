import { describe, expect, it } from 'vitest'
import type { Incident } from '@/api/types'
import { listedIncidents } from './listed-incidents'

const incident = (n: number, status: Incident['status'] = 'resolved') => ({ id: `i${n}`, status }) as Incident

describe('listedIncidents', () => {
  it('keeps an old ongoing incident on top and cuts the resolved ones', () => {
    const list = [...Array.from({ length: 30 }, (_, n) => incident(n)), incident(30, 'ongoing')]
    expect(listedIncidents(list, false).map((i) => i.id)).toEqual(['i30', 'i0', 'i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8'])
    expect(listedIncidents(list, true)).toHaveLength(31)
  })

  it('never hides an ongoing one', () => {
    const list = Array.from({ length: 14 }, (_, n) => incident(n, 'ongoing'))
    expect(listedIncidents([...list, incident(14)], false)).toHaveLength(14)
  })
})
