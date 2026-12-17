import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { LbBuild, LbHosts, LbTestInfo, Leaderboard } from '../../src/api/types.ts'
import { DEFAULT_SUITE, TIER2_TESTS, mergeResults } from '../../src/lib/leaderboard-merge.ts'
import type { ResultsStore } from './results.ts'
import type { LogoCache } from './logos.ts'

/**
 * The historic leaderboard: a seed of every build measured before SparkMan stored results itself (a JSON file in
 * the site's state folder, made by the site's own scripts; never in this repository), merged with SparkMan's stored
 * results. Host names come from run records (each result's hosts), the seed's local host file, and the fleet
 * config's groups read at request time.
 */

interface Seed {
  generated?: string
  lastMeasured?: string
  suite?: string
  method?: Record<string, unknown>
  tests?: LbTestInfo[]
  builds?: LbBuild[]
  pairs?: Leaderboard['pairs']
}

/** The seed's host file: per build, which nodes ran each test and speed figure, and where that is written. */
interface SeedHosts {
  groupLabels?: Record<string, string>
  builds?: Record<string, Omit<LbHosts, 'groups'> & { groups?: string[] }>
}

export interface LeaderboardOptions {
  /** folder with seed.json and site-hosts.json */
  dir: string
  results: ResultsStore | null
  logos: LogoCache | null
  /** fleet.json groups and optional labels, read at request time */
  groups: () => { id: string; nodeIds: string[]; label?: string }[]
}

function readJson<T>(file: string): { value: T | null; problem: string | null } {
  if (!existsSync(file)) return { value: null, problem: `${path.basename(file)} not found` }
  try {
    return { value: JSON.parse(readFileSync(file, 'utf8')) as T, problem: null }
  } catch (e) {
    return { value: null, problem: `${path.basename(file)}: ${e instanceof Error ? e.message : String(e)}` }
  }
}

export class LeaderboardService {
  private opts: LeaderboardOptions

  constructor(opts: LeaderboardOptions) {
    this.opts = opts
  }

  get(): Leaderboard {
    const seedRead = readJson<Seed>(path.join(this.opts.dir, 'seed.json'))
    const seed = seedRead.value ?? {}
    const hostRead = readJson<SeedHosts>(path.join(this.opts.dir, 'site-hosts.json'))
    const siteHosts = hostRead.value?.builds ?? {}
    const fleetGroups = this.opts.groups()
    const groups = Object.fromEntries(fleetGroups.map((g) => [g.id, g.nodeIds]))
    const groupLabels = { ...(hostRead.value?.groupLabels ?? {}), ...Object.fromEntries(fleetGroups.filter((g) => g.label).map((g) => [g.id, g.label!])) }
    const groupsOf = (hosts: string[]) => fleetGroups.filter((g) => g.nodeIds.some((n) => hosts.includes(n))).map((g) => g.id)

    const seedBuilds = (Array.isArray(seed.builds) ? seed.builds : []).map((b) => {
      const sh = siteHosts[b.id]
      return { ...b, hosts: sh ? { ...sh, groups: groupsOf(sh.hosts) } : null }
    })
    const results = this.opts.results?.list() ?? []
    const builds = mergeResults(seedBuilds, results).map((b) => {
      const hosts = b.hosts ? { ...b.hosts, groups: groupsOf(b.hosts.hosts) } : null
      return { ...b, hosts, org: this.logo(b.org), builderOrg: this.logo(b.builderOrg) }
    })
    // paired sign tests the full suite stored against each run's reference build
    const pairs: Leaderboard['pairs'] = { ...(seed.pairs ?? {}) }
    for (const r of results) {
      const x = r.result as { test?: string; reference?: string | null; pair?: Leaderboard['pairs'][string][string] | null }
      if (r.kind !== 'tier2' || !x.reference || !x.pair || !x.test) continue
      const key = `${r.build.id}|${x.reference}`
      pairs[key] = { ...(pairs[key] ?? {}), [x.test]: x.pair }
    }
    const dates = builds.map((b) => b.measured).filter((d): d is string => !!d).sort()
    return {
      generated: seed.generated ?? null,
      lastMeasured: dates[dates.length - 1] ?? seed.lastMeasured ?? null,
      suite: seed.suite ?? DEFAULT_SUITE,
      method: seed.method ?? {},
      tests: Array.isArray(seed.tests) && seed.tests.length ? seed.tests : TIER2_TESTS,
      builds,
      pairs,
      groups,
      groupLabels,
      resultCount: results.length,
      seedProblem: seedRead.problem,
    }
  }

  /** The org with its cached logo URL, or no logo (the page shows initials); a new org's logo is fetched once. */
  private logo(org: LbBuild['org']): LbBuild['org'] {
    if (!org) return org ?? null
    const cache = this.opts.logos
    if (!cache || !org.id) return { ...org, logo: null }
    if (cache.has(org.id)) return { ...org, logo: `/api/fleet/leaderboard/logos/${encodeURIComponent(org.id)}` }
    void cache.ensure(org.id)
    return { ...org, logo: null }
  }
}
