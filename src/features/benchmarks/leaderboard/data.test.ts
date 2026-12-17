import { describe, expect, it } from 'vitest'
import { mockLeaderboard } from '@/api/mock/leaderboard'
import type { LbBuild, Leaderboard } from '@/api/types'
import { bestOf, makeBoard, pairTest, rankBuilds } from './data'

function build(id: string, over: Partial<LbBuild> = {}): LbBuild {
  return {
    id, name: id, baseModel: 'M', family: 'M', origin: 'ours', quant: 'q', quantDetail: '', engine: 'e', sparks: 1, measured: null, firstMeasured: null,
    tier2: { tests: {}, categories: {} }, speed: {}, quick: {}, extra: [], history: [], links: [], notes: [],
    ran: { t2First: null, t2Last: null, speedFirst: null, speedLast: null }, ...over,
  }
}
const overall = (mean: number, half: number) => ({ tier2: { tests: {}, categories: { overall: { mean, lo: mean - half, hi: mean + half, n: 100 } } } })
const decode = (v: number) => ({ speed: { decode1: { value: v, unit: 'tok/s', source: { file: 'f' } } } })

describe('shared ranks', () => {
  it('overlapping intervals share a rank; a build is behind only when another interval sits wholly above it', () => {
    const r = rankBuilds([build('a', overall(0.8, 0.02)), build('b', overall(0.79, 0.02)), build('c', overall(0.7, 0.02)), build('d')], 'overall')
    expect(r.map((x) => [x.build.id, x.rank])).toEqual([['a', 1], ['b', 1], ['c', 3], ['d', null]])
  })

  it('speed: ahead only by more than 3%', () => {
    const r = rankBuilds([build('a', decode(100)), build('b', decode(98)), build('c', decode(90))], 'decode1')
    expect(r.map((x) => x.rank)).toEqual([1, 1, 3])
  })
})

describe('best marks', () => {
  const pairs: Leaderboard['pairs'] = { 'a|b': { 'cat:overall': { p: 0.001, a_wins: 30, b_wins: 8, matched: 1977 } }, 'a|c': { 'cat:overall': { p: 0.2, a_wins: 12, b_wins: 9, matched: 1977 } } }

  it('marks the top Tier 2 build only when the sign test against the next gives p < 0.006', () => {
    expect(bestOf([build('a', overall(0.8, 0.02)), build('b', overall(0.75, 0.02))], 'overall', pairs).id).toBe('a')
  })

  it('does NOT mark when p is above the bar, or when the two share no items (negative controls)', () => {
    expect(bestOf([build('a', overall(0.8, 0.02)), build('c', overall(0.79, 0.02))], 'overall', pairs).id).toBeNull()
    const none = bestOf([build('a', overall(0.8, 0.02)), build('z', overall(0.6, 0.02))], 'overall', pairs)
    expect(none.id).toBeNull()
    expect(none.note).toMatch(/No shared items/)
  })

  it('marks a speed lead of 3% or more and never one under it', () => {
    expect(bestOf([build('a', decode(104)), build('b', decode(100))], 'decode1', {}).id).toBe('a')
    expect(bestOf([build('a', decode(102.9)), build('b', decode(100))], 'decode1', {}).id).toBeNull()
  })

  it('reads a pair from either side, swapping wins', () => {
    expect(pairTest(pairs, 'b', 'a', 'overall')).toEqual({ p: 0.001, a_wins: 8, b_wins: 30, matched: 1977 })
  })
})

describe('board', () => {
  it('derives families, engines, Spark counts and short host names from the data', () => {
    const b = makeBoard(mockLeaderboard())
    expect(b.builds.length).toBeGreaterThan(4)
    expect(b.sparks).toEqual([1, 2, 4])
    expect(b.groupLabel('quad')).toBe('GX10 switch')
    expect(b.groupLabel('unknown')).toBe('unknown')
    expect(b.buildById('nope')).toBeNull()
    expect(b.shortHost('spark-01')).toBe('spark-01')
  })
})
