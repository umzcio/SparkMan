import type { QualityBenchResult, QualityCategory } from '@/api/types'
import { qualityVersions } from '@/lib/bench'
import { comparePaired, type PairedComparison } from '@/lib/stats'

export interface QualityCompareRow {
  category: QualityCategory
  a: number
  b: number
  delta: number
}

export interface QualityComparison extends PairedComparison {
  rows: QualityCompareRow[]
  /** mean of the shared categories' percentages */
  scoreA: number | null
  scoreB: number | null
  /** items left out because one of the runs didn't score them */
  excluded: number
}

/** Same questions, scored by the same rules: only then is item 12 of one run the same thing as item 12 of the other. */
export function comparable(a: QualityBenchResult, b: QualityBenchResult): boolean {
  const [va, vb] = [qualityVersions(a), qualityVersions(b)]
  return va.suite === vb.suite && va.scoring === vb.scoring
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null)

/** Compare two quality runs over the categories both ran, pairing items by their stable ids. */
export function compareQuality(a: QualityBenchResult, b: QualityBenchResult): QualityComparison {
  const pairs = a.categories.flatMap((ca) => {
    const cb = b.categories.find((x) => x.category === ca.category)
    return cb ? [[ca, cb] as const] : []
  })
  const outcomesA: boolean[] = []
  const outcomesB: boolean[] = []
  let excluded = 0
  for (const [ca, cb] of pairs) {
    for (let i = 0; i < Math.min(ca.passed.length, cb.passed.length); i++) {
      const [pa, pb] = [ca.passed[i], cb.passed[i]]
      // a request that failed or a reply cut off before its answer is neither right nor wrong
      if (pa === null || pb === null) {
        excluded++
        continue
      }
      outcomesA.push(pa)
      outcomesB.push(pb)
    }
  }
  return {
    ...comparePaired(outcomesA, outcomesB),
    rows: pairs.map(([ca, cb]) => ({ category: ca.category, a: ca.percent, b: cb.percent, delta: cb.percent - ca.percent })),
    scoreA: mean(pairs.map(([ca]) => ca.percent)),
    scoreB: mean(pairs.map(([, cb]) => cb.percent)),
    excluded,
  }
}

/** "p = 0.031", "p < 0.001" */
export function formatPValue(p: number): string {
  if (p < 0.001) return 'p < 0.001'
  return `p = ${p.toFixed(3)}`
}
