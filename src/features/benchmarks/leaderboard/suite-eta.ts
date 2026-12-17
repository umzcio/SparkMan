import type { SuiteRun, SuiteStage } from '@/api/types'

/** How long a stage still has to go: its estimate less the time it has run (never below a minute while running). */
export function stageLeft(s: SuiteStage, now: number): number {
  if (s.status === 'done' || s.status === 'failed' || s.status === 'skipped') return 0
  const est = s.estimateMs ?? 0
  if (s.status === 'running' && s.startedAt !== null) return Math.max(Math.min(60_000, est), est - (now - s.startedAt))
  return est
}

/**
 * When a running suite should end. Tier 2 starts on the other replicas once the gates pass and runs beside the
 * first replica's own stages, so the run ends at the later of the two paths.
 */
export function suiteEta(run: SuiteRun, now: number): number | null {
  if (run.status !== 'running') return null
  const left = (ids: string[]) => run.stages.filter((s) => ids.includes(s.id)).reduce((a, s) => a + stageLeft(s, now), 0)
  const head = left(['prepare', 'speed', 'gates'])
  const own = left(['quality', 'tool-eval', 'load'])
  const t2 = left(['tier2'])
  return now + head + Math.max(own, t2) + left(['cleanup'])
}
