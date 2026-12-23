import type { Job, JobState } from '@/api/types'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

const DOT: Record<JobState, string> = { running: 'bg-level-info motion-safe:animate-pulse', done: 'bg-brand', failed: 'bg-level-error', stopped: 'bg-muted-foreground', lost: 'bg-level-warn' }
const TEXT: Record<JobState, string> = { running: 'border-level-info/40 text-level-info', done: 'border-brand/40 text-brand', failed: 'border-level-error/40 text-level-error', stopped: 'text-muted-foreground', lost: 'border-level-warn/40 text-level-warn' }
const TITLE: Record<JobState, string> = {
  running: 'Still running',
  done: 'Exited 0',
  failed: 'Ended with an error, or was killed',
  stopped: 'Someone stopped it (Ctrl-C, SIGTERM or a hangup)',
  lost: 'The record says running, but the `pnpm job run` process that would finish it is gone (killed, or the host restarted)',
}

export function JobStatePill({ job }: { job: Pick<Job, 'state' | 'exitCode' | 'signal'> }) {
  const detail = job.state === 'failed' ? (job.signal ?? (job.exitCode !== undefined ? `exit ${job.exitCode}` : '')) : ''
  return (
    <Badge variant="outline" className={cn('gap-1.5 capitalize', TEXT[job.state])} title={TITLE[job.state]} data-testid="job-state" data-state={job.state}>
      <span className={cn('size-1.5 rounded-full', DOT[job.state])} aria-hidden />
      {job.state}
      {detail && <span className="font-mono normal-case opacity-80">{detail}</span>}
    </Badge>
  )
}
