import type { Build } from './data'

/** The leaderboard's filter bar: search text, base model, engine, Spark count, who built it, which Spark group ran it. */
export interface Filters {
  q: string
  base: string
  engine: string
  sparks: string
  origin: 'all' | 'ours' | 'community'
  group: string
}
export const NO_FILTERS: Filters = { q: '', base: 'all', engine: 'all', sparks: 'all', origin: 'all', group: 'all' }

export function applyFilters(builds: Build[], f: Filters) {
  const q = f.q.trim().toLowerCase()
  return builds.filter(
    (b) =>
      (f.base === 'all' || b.baseModel === f.base) &&
      (f.engine === 'all' || b.engine === f.engine) &&
      (f.sparks === 'all' || String(b.sparks) === f.sparks) &&
      (f.origin === 'all' || b.origin === f.origin) &&
      (f.group === 'all' || (f.group === 'none' ? !b.hosts?.hosts.length : (b.hosts?.groups ?? []).includes(f.group))) &&
      (!q || [b.name, b.baseModel, b.quant, b.engine, b.engineCommit ?? '', b.recipeBy ?? ''].join(' ').toLowerCase().includes(q)),
  )
}
