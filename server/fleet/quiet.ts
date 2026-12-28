import type { Job } from '../../src/api/types.ts'

/**
 * Whether a node's GPU has been quiet enough for a measurement. Load from a run's own project doesn't count: SparkMan
 * knows when its launchers ran and where, and a job can say which nodes it uses (`pnpm job run --node`). All other load
 * does, whoever it is from.
 */

export const QUIET_MS = 15 * 60_000
/** more than this, on average over QUIET_MS, isn't quiet */
export const QUIET_PCT = 20
/** a GPU's reading trails what it does, and an engine takes a moment to go */
const TRAIL_MS = 30_000
/** a job's load is over when the last minute was quiet */
const LATELY_MS = 60_000

export interface Sample {
  t: number
  gpuUtil: number
}
/** when something ran; to null: it still does */
export interface Span {
  from: number
  to: number | null
}

const during = (t: number, spans: readonly Span[]) => spans.some((s) => t >= s.from && t <= (s.to ?? Infinity) + TRAIL_MS)

/** the average load, with what falls into `own` counted as none */
export function loadBeside(samples: readonly Sample[], own: readonly Span[]): number {
  return samples.length ? samples.reduce((sum, s) => sum + (during(s.t, own) ? 0 : s.gpuUtil), 0) / samples.length : 0
}

export const sameProject = (a: string | null | undefined, b: string | null | undefined): boolean => !!a?.trim() && a.trim().toLowerCase() === b?.trim().toLowerCase()

/** Why `node` isn't quiet, null when it is. `samples` are those of the last QUIET_MS. */
export function notQuiet(
  node: string,
  samples: readonly Sample[],
  own: { launchers: readonly Span[]; jobs: () => readonly Pick<Job, 'name' | 'startedAt' | 'endedAt'>[] },
  now: number,
): string | null {
  const all = loadBeside(samples, [])
  if (all <= QUIET_PCT) return null
  const beside = loadBeside(samples, own.launchers)
  if (beside <= QUIET_PCT) return null
  const jobs = own.jobs().map((j) => ({ name: j.name, from: j.startedAt, to: j.endedAt ?? null }))
  const rest = loadBeside(samples, [...own.launchers, ...jobs])
  if (rest <= QUIET_PCT) {
    // unlike a launcher, a job can still be on the GPU: nothing else says so
    const lately = loadBeside(samples.filter((s) => s.t > now - LATELY_MS), own.launchers)
    const job = jobs.find((j) => j.to === null) ?? jobs[0]
    return lately > QUIET_PCT ? `${node}'s GPU is still busy (${Math.round(lately)}% in the last minute) with the project's own job "${job.name}"` : null
  }
  return `${node}'s GPU was ${Math.round(rest)}% busy over the last 15 minutes${Math.round(rest) < Math.round(all) ? ", not counting the project's own runs" : ''}`
}
