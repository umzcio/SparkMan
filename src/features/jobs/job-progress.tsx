import type { Job, JobProgress } from '@/api/types'
import { Progress } from '@/components/ui/progress'
import { formatDuration, formatPercent, formatRelative } from '@/lib/format'
import { doneText } from '@/lib/jobs'
import { percentDone } from './format'

/** "last result 4m ago", or in amber that none has come for longer than usual */
export function LastResult({ progress: p, now }: { progress: JobProgress; now: number }) {
  if (p.lastAt === undefined) return <>no results yet</>
  if (p.slow) return <span className="text-level-warn" title="Over twice the longest wait between two results so far">no new result for {formatDuration(now - p.lastAt)}</span>
  return <>last result {formatRelative(p.lastAt, now)}</>
}

const Silent = () => <span className="text-level-warn" title="Its results or its log may be on a network mount that went away. SparkMan tries again every minute.">its files don’t answer</span>

/** How far a running job is; one that doesn't say shows when it last wrote something. */
export function ProgressCell({ job, now }: { job: Job; now: number }) {
  const p = job.progress
  if (!p) return <span className="text-xs text-muted-foreground">{job.stale ? <Silent /> : job.lastOutputAt ? `Last output ${formatRelative(job.lastOutputAt, now)}` : 'No output yet'}</span>
  const pct = percentDone(p)
  return (
    <div className="flex w-full flex-col gap-1.5 max-md:max-w-60">
      <div className="flex w-full items-baseline justify-between gap-3 font-mono text-sm tabular-nums">
        <span>{doneText(p)}</span>
        {pct !== null && <span className="text-xs text-muted-foreground">{formatPercent(pct)}</span>}
      </div>
      {pct !== null && <Progress value={pct} aria-label="Results in" className="h-1.5 [&>[data-slot=progress-indicator]]:bg-brand" />}
      <span className="text-left text-xs text-muted-foreground">{job.stale ? <Silent /> : <LastResult progress={p} now={now} />}</span>
    </div>
  )
}
