import { SquareTerminal } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useJobs } from '@/api/hooks'
import type { Job } from '@/api/types'
import { CopyButton } from '@/components/copy-button'
import { PageBody, PageHeader } from '@/components/page-header'
import { EmptyState, QueryState } from '@/components/query-state'
import { StatusLine } from '@/components/status-line'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useJobsStatus } from '@/features/status/page-status'
import { formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { commandLine, FIRST_TAIL, FULL_TAIL, jobDuration } from './format'
import { TerminalView, useJobOutput } from './job-output'
import { JobStatePill } from './job-state'

/** a clock for durations that keep counting */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

function JobList({ jobs, selectedId, onSelect, now }: { jobs: Job[]; selectedId: string | null; onSelect: (id: string) => void; now: number }) {
  return (
    <Card className="gap-0 py-0 lg:min-h-0 lg:overflow-hidden">
      <CardHeader className="border-b py-4">
        <CardTitle className="flex items-center gap-2 text-sm">
          <SquareTerminal className="size-4 text-muted-foreground" />
          Jobs
          <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">{jobs.length}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="max-h-80 overflow-y-auto p-0 lg:max-h-none lg:min-h-0 lg:flex-1">
        <ul className="flex flex-col divide-y" aria-label="Jobs">
          {jobs.map((job) => {
            const selected = job.id === selectedId
            return (
              <li key={job.id} data-testid="job-row" data-state={job.state}>
                <button
                  type="button"
                  onClick={() => onSelect(job.id)}
                  aria-current={selected ? 'true' : undefined}
                  className={cn(
                    'flex w-full min-w-0 flex-col gap-1 border-l-2 px-4 py-2.5 text-left transition-colors duration-150 hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                    selected ? 'border-brand bg-muted/40' : 'border-transparent',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{job.name}</span>
                    <JobStatePill job={job} />
                  </span>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                    <span>{formatDateTime(job.startedAt)}</span>
                    <span aria-hidden>·</span>
                    <span>{jobDuration(job, now)}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </CardContent>
    </Card>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm tabular-nums">{children}</dd>
    </div>
  )
}

function JobDetailPane({ listed, now }: { listed: Job; now: number }) {
  const [tail, setTail] = useState(FIRST_TAIL)
  const output = useJobOutput(listed.id, tail)
  // the stream's record is fresher than the list's while it is open
  const job = output.job?.id === listed.id ? output.job : listed
  const cmd = commandLine(job.command)
  return (
    <Card className="h-[75dvh] min-h-[24rem] gap-3 py-4 lg:h-auto lg:min-h-0 lg:flex-1" data-testid="job-detail">
      <CardHeader className="gap-3 px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CardTitle className="min-w-0 truncate text-base">{job.name}</CardTitle>
          <JobStatePill job={job} />
          <span className="ml-auto font-mono text-xs text-muted-foreground">{job.id}</span>
        </div>
        <div className="flex min-w-0 items-start gap-2">
          <code className="min-w-0 flex-1 rounded-md bg-surface-2 px-2 py-1.5 font-mono text-xs break-all">{cmd}</code>
          <CopyButton value={cmd} label="Copy" toastText="Command copied" />
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          <Fact label="Started">{formatDateTime(job.startedAt)}</Fact>
          <Fact label={job.state === 'running' ? 'Running for' : 'Took'}>{jobDuration(job, now)}</Fact>
          <Fact label="Result">{job.state === 'running' ? '—' : job.state === 'lost' ? 'unknown' : (job.signal ?? `exit ${job.exitCode ?? '?'}`)}</Fact>
          <Fact label="Folder">
            <span className="font-mono text-xs" title={job.cwd}>{job.cwd ?? '—'}</span>
          </Fact>
        </dl>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col px-4">
        <TerminalView output={output} onLoadMore={tail < FULL_TAIL ? () => setTail(FULL_TAIL) : undefined} />
      </CardContent>
    </Card>
  )
}

export function JobsPage({ jobId, onSelect }: { jobId?: string; onSelect: (id: string) => void }) {
  const status = useJobsStatus()
  const jobs = useJobs()
  const now = useNow(1000)
  const detail = useRef<HTMLDivElement>(null)
  const selected = jobs.data?.find((j) => j.id === jobId) ?? jobs.data?.[0] ?? null

  const select = (id: string) => {
    onSelect(id)
    // on a phone the output sits under the list
    if (window.matchMedia('(max-width: 1023px)').matches) requestAnimationFrame(() => detail.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  return (
    <>
      <PageHeader
        fleetData="jobs"
        crumbs={[{ label: 'Jobs', to: '/jobs' }, { label: selected?.name ?? 'All jobs' }]}
        title="Jobs"
        description={<StatusLine items={status} />}
      />
      <PageBody>
        <QueryState
          query={jobs}
          skeleton={<Skeleton className="h-96 w-full" />}
          isEmpty={(d) => d.length === 0}
          empty={
            <EmptyState
              title="No jobs yet"
              description={
                <>
                  Start long commands on the SparkMan host with <code className="font-mono text-xs">pnpm -s job run --name "…" -- &lt;command&gt;</code> and
                  watch their output here.
                </>
              }
            />
          }
        >
          {(list) => (
            <div className="grid gap-4 md:gap-6 lg:h-[calc(100svh-14rem)] lg:min-h-[28rem] lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
              <JobList jobs={list} selectedId={selected?.id ?? null} onSelect={select} now={now} />
              <div ref={detail} className="flex min-h-0 min-w-0 scroll-mt-4 flex-col">
                {selected && <JobDetailPane key={selected.id} listed={selected} now={now} />}
              </div>
            </div>
          )}
        </QueryState>
      </PageBody>
    </>
  )
}
