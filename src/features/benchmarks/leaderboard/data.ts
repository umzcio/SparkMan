import { createContext, useContext } from 'react'
import type {
  LbBuild, LbCatId, LbHosts, LbInterval, LbMeasure, LbOrg, LbPairTest, LbQuickId, LbSource, LbSpeedId, LbTestId, LbTestInfo, LbTestScore, Leaderboard,
} from '@/api/types'
import { SPEED_IDS, TIER2_TESTS } from '@/lib/leaderboard-merge'

/**
 * The leaderboard's data layer. Everything comes from GET /fleet/leaderboard (the site's seed of historic builds
 * merged with SparkMan's stored results); the rules for ranks and best marks live here.
 */

export type TestId = LbTestId
export type CatId = LbCatId
export type SpeedId = LbSpeedId
export type QuickId = LbQuickId
export type Source = LbSource
export type Measure = LbMeasure
export type TestScore = LbTestScore
export type Build = LbBuild
export type Org = LbOrg
export type PairTest = LbPairTest
export type Interval = LbInterval

/** The Tier 2 tests (suite 2026.11-2); the server sends the same list. */
export const TESTS: LbTestInfo[] = TIER2_TESTS

/** One leaderboard response with the lookups every view needs. */
export interface Board {
  data: Leaderboard
  builds: Build[]
  buildById: (id: string) => Build | null
  hostsOf: (id: string) => LbHosts | null
  /** node ids without the prefix every node shares (the prefix comes from the data, not code) */
  shortHost: (h: string) => string
  hostGroups: string[]
  groupLabel: (g: string) => string
  families: string[]
  engines: string[]
  sparks: number[]
  familyColor: (base: string) => string
  pairTest: (a: string, b: string, k: ColKey) => PairTest | null
}

export function makeBoard(data: Leaderboard): Board {
  const builds = data.builds
  const byId = new Map(builds.map((b) => [b.id, b]))
  const allHosts = [...new Set([...Object.values(data.groups).flat(), ...builds.flatMap((b) => b.hosts?.hosts ?? [])])]
  const prefix = allHosts.length > 1 ? allHosts.reduce((p, h) => { let i = 0; while (i < p.length && p[i] === h[i]) i++; return p.slice(0, i) }) : ''
  const families = [...new Set(builds.map((b) => b.baseModel))]
  return {
    data,
    builds,
    buildById: (id) => byId.get(id) ?? null,
    hostsOf: (id) => byId.get(id)?.hosts ?? null,
    shortHost: (h) => (prefix && h.startsWith(prefix) && h.length > prefix.length ? h.slice(prefix.length) : h),
    hostGroups: Object.keys(data.groups),
    groupLabel: (g) => data.groupLabels[g] ?? g,
    families,
    engines: [...new Set(builds.map((b) => b.engine))],
    sparks: [...new Set(builds.map((b) => b.sparks))].sort((a, b) => a - b),
    // one color per base model, from the theme's categorical set
    familyColor: (base) => `var(--cat-${(Math.max(0, families.indexOf(base)) % 7) + 1})`,
    pairTest: (a, b, k) => pairTest(data.pairs, a, b, k),
  }
}

const BoardContext = createContext<Board | null>(null)
export const BoardProvider = BoardContext.Provider

export function useBoard(): Board {
  const b = useContext(BoardContext)
  if (!b) throw new Error('useBoard outside BoardProvider')
  return b
}

/** Tier 2 leads count only past this sign-test p against the next build; speed leads only past 3%. */
export const P_BEST = 0.006
export const SPEED_LEAD = 1.03

export type Tab = 'overall' | 'coding' | 'reasoning' | 'tools' | 'speed'
export const TABS: { id: Tab; label: string; blurb: string }[] = [
  { id: 'overall', label: 'Overall', blurb: 'ZR Eval overall: the unweighted mean of the 8 tests, shown only when all 8 were measured' },
  { id: 'coding', label: 'Coding', blurb: 'LiveBench coding (128 problems, unit tests); Terminal-Bench 2.1 where we ran it' },
  { id: 'reasoning', label: 'Reasoning', blurb: 'Mean of GPQA Diamond, MMLU-Pro (700) and AIME 2025' },
  { id: 'tools', label: 'Tool use', blurb: 'Mean of BFCL live multiple and BFCL multi-turn' },
  { id: 'speed', label: 'Speed', blurb: 'Ranked by decode tok/s at 1 stream, on code at temperature 0 unless a figure’s own settings say otherwise; a lead under 3% is a tie' },
]

/** The column each tab ranks by. */
export type ColKey = TestId | CatId | SpeedId | QuickId
export const RANK_KEY: Record<Tab, ColKey> = { overall: 'overall', coding: 'livebench_coding', reasoning: 'reasoning', tools: 'tools', speed: 'decode1' }

export const SPEED_LABEL: Record<SpeedId, string> = {
  decode1: 'Decode 1×', decode2: 'Decode 2×', decode4: 'Decode 4×', prose1: 'Prose 1×', prose2: 'Prose 2×', prose4: 'Prose 4×', prefill8k: 'Prefill 8K', ttft: 'TTFT',
}
/** Speed figures worth a line for these builds: prose at T=1 came later, so it is listed only where one of them has it. */
export const speedKeys = (builds: Build[]): SpeedId[] => SPEED_IDS.filter((k) => !k.startsWith('prose') || builds.some((b) => b.speed[k]))
export const QUICK_LABEL: Record<QuickId, string> = { quality: 'Quick quality', toolEval: 'Tool eval', tbench: 'Terminal-Bench 2.1 (Terminus 2, 6×)' }
export const CAT_LABEL: Record<CatId, string> = { overall: 'ZR Eval overall', reasoning: 'Reasoning', coding: 'Coding', tools: 'Tool use' }

const isTest = (k: ColKey): k is TestId => TESTS.some((t) => t.id === k)
const isCat = (k: ColKey): k is CatId => k === 'overall' || k === 'reasoning' || k === 'coding' || k === 'tools'
export const isSpeed = (k: ColKey): k is SpeedId => k in SPEED_LABEL
export const lowerIsBetter = (k: ColKey) => k === 'ttft'

/** A Tier 2 score with its interval (tests and categories), or null. */
export function interval(b: Build, k: ColKey): Interval | null {
  if (isTest(k)) return b.tier2.tests[k] ?? null
  if (isCat(k)) {
    if (k === 'coding') return b.tier2.tests.livebench_coding ?? null
    return b.tier2.categories[k] ?? null
  }
  return null
}

/** The plain number a column sorts by (percent for scores). */
export function valueOf(b: Build, k: ColKey): number | null {
  const iv = interval(b, k)
  if (iv) return iv.mean * 100
  if (isSpeed(k)) return b.speed[k]?.value ?? null
  if (k === 'quality' || k === 'toolEval' || k === 'tbench') return b.quick[k]?.value ?? null
  return null
}

export function pairTest(pairs: Leaderboard['pairs'], a: string, b: string, k: ColKey): PairTest | null {
  const key = isTest(k) ? k : k === 'coding' ? 'livebench_coding' : `cat:${k}`
  const ab = pairs[`${a}|${b}`]?.[key]
  if (ab) return ab
  const ba = pairs[`${b}|${a}`]?.[key]
  return ba ? { ...ba, a_wins: ba.b_wins, b_wins: ba.a_wins } : null
}

export interface Ranked {
  build: Build
  rank: number | null
  value: number | null
}

/**
 * Arena-style shared ranks: a build's rank is 1 + the number of builds that are clearly ahead of it. Scores:
 * clearly ahead = the other's 95% interval sits wholly above this one's. Speed: ahead by more than 3%.
 * Builds without the ranking measurement come last, unranked.
 */
export function rankBuilds(builds: Build[], k: ColKey): Ranked[] {
  const withV = builds.map((b) => ({ build: b, value: valueOf(b, k) }))
  const has = withV.filter((x) => x.value !== null)
  const lower = lowerIsBetter(k)
  const ranked = has.map((x) => {
    const iv = interval(x.build, k)
    const ahead = has.filter((y) => {
      if (y === x) return false
      if (iv) {
        const o = interval(y.build, k)!
        return o.lo > iv.hi
      }
      return lower ? y.value! * SPEED_LEAD < x.value! : y.value! > x.value! * SPEED_LEAD
    }).length
    return { ...x, rank: 1 + ahead }
  })
  ranked.sort((a, b) => a.rank - b.rank || (lower ? a.value! - b.value! : b.value! - a.value!))
  return [...ranked, ...withV.filter((x) => x.value === null).map((x) => ({ ...x, rank: null }))]
}

export type Best = { id: string; note: string } | { id: null; note: string }

/** Our rule for marking a column's best value among the shown builds. */
export function bestOf(builds: Build[], k: ColKey, pairs: Leaderboard['pairs']): Best {
  const vals = builds.map((b) => ({ b, v: valueOf(b, k) })).filter((x) => x.v !== null) as { b: Build; v: number }[]
  if (vals.length < 2) return { id: null, note: 'Fewer than two builds measured' }
  const lower = lowerIsBetter(k)
  vals.sort((x, y) => (lower ? x.v - y.v : y.v - x.v))
  const [top, next] = vals
  if (isSpeed(k)) {
    const lead = lower ? next.v / top.v : top.v / next.v
    return lead >= SPEED_LEAD
      ? { id: top.b.id, note: `${((lead - 1) * 100).toFixed(1)}% ahead of ${next.b.name}` }
      : { id: null, note: `Lead over ${next.b.name} is ${((lead - 1) * 100).toFixed(1)}%, under 3%: a tie` }
  }
  if (k === 'quality' || k === 'toolEval' || k === 'tbench') return { id: null, note: 'Not marked: the quick suites keep no paired items, so no significance test applies' }
  const pt = pairTest(pairs, top.b.id, next.b.id, k)
  if (!pt) return { id: null, note: `No shared items with ${next.b.name}: no test, no mark` }
  return pt.p < P_BEST
    ? { id: top.b.id, note: `Sign test vs ${next.b.name}: p = ${fmtP(pt.p)} (${pt.a_wins} items won, ${pt.b_wins} lost)` }
    : { id: null, note: `Sign test vs ${next.b.name}: p = ${fmtP(pt.p)}, not below ${P_BEST}` }
}

export const fmtP = (p: number) => (p < 0.001 ? p.toExponential(1) : p.toFixed(3))
export const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? '—' : (v * 100).toFixed(d))
export function fmtSpeed(k: SpeedId, v: number | null | undefined): string {
  if (v === null || v === undefined) return '—'
  if (k === 'ttft') return v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`
  if (k === 'prefill8k') return v >= 1000 ? `${(v / 1000).toFixed(1)}K` : v.toFixed(0)
  return v >= 100 ? v.toFixed(0) : v.toFixed(1)
}
export const fmtDate = (d: string | null | undefined) =>
  d && /^\d{4}-\d{2}-\d{2}/.test(d) ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : (d ?? '—')

/** Month and day only (the cell's title gives full dates): "Dec 7 – 9", "Nov 30 – Dec 2", or one day. */
export function fmtRange(a: string | null | undefined, b: string | null | undefined): string {
  if (!a && !b) return '—'
  const x = fmtShortDate(a ?? b)
  const y = fmtShortDate(b ?? a)
  if (x === y) return x
  return x.slice(0, 3) === y.slice(0, 3) ? `${x} – ${y.slice(4)}` : `${x} – ${y}`
}

export const fmtShortDate = (d: string | null | undefined) =>
  d && /^\d{4}-\d{2}-\d{2}/.test(d) ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—'

/** Two builds worth comparing when the URL names none: the top two by Tier 2 overall that share a base model. */
export function defaultCompare(board: Board): string[] {
  const ranked = rankBuilds(board.builds, 'overall').map((r) => r.build)
  for (const b of ranked) {
    const sib = ranked.find((x) => x.id !== b.id && x.baseModel === b.baseModel)
    if (sib) return [b.id, sib.id]
  }
  return ranked.slice(0, 2).map((b) => b.id)
}
