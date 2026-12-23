import { Link } from '@tanstack/react-router'
import { CircleCheckBig, Clock, Hourglass, ListChecks, SquareTerminal, Timer } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useJob } from '@/api/hooks'
import type { JobInfo, JobSource } from '@/api/types'
import { CopyButton } from '@/components/copy-button'
import { PageBody, PageHeader } from '@/components/page-header'
import { EmptyState, QueryState } from '@/components/query-state'
import { StatTile } from '@/components/stat-tile'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { formatDateTime, formatDuration, formatNumber, formatPercent, formatRelative } from '@/lib/format'
import { doneText } from '@/lib/jobs'
import { stagger } from '@/lib/motion'
import { useNow } from '@/lib/use-now'
import { commandLine, FIRST_TAIL, FULL_TAIL, jobDuration, percentDone, timeLeft } from './format'
import { TerminalView, useJobOutput } from './job-output'
import { JobStatePill } from './job-state'

const MIN = 60_000

function Tiles({ job, now }: { job: JobInfo; now: number }) {
  const { progress: p } = job
  const running = job.state === 'running'
  const pct = p ? percentDone(p) : null
  const left = timeLeft(p, now)
  const pace = p?.perHour ? `${p.perHour >= 10 ? formatNumber(Math.round(p.perHour)) : p.perHour.toFixed(1)} an hour` : null
  const tiles: { key: string; show: boolean; tile: Omit<Parameters<typeof StatTile>[0], 'testId' | 'style' | 'className'> }[] = [
    { key: 'time', show: true, tile: { label: running ? 'Running for' : 'Took', icon: Timer, value: jobDuration(job, now), hint: running ? `since ${formatDateTime(job.startedAt)}` : `started ${formatDateTime(job.startedAt)}` } },
    {
      key: 'results',
      show: Boolean(p),
      tile: {
        label: 'Results', icon: ListChecks, tone: 'brand', value: p ? doneText(p) : '',
        hint: (
          <span className="flex flex-col gap-1.5">
            {pct !== null && <Progress value={pct} aria-label="Results in" className="h-1.5 [&>[data-slot=progress-indicator]]:bg-brand" />}
            <span>{[pct === null ? null : formatPercent(pct), pace].filter(Boolean).join(' · ') || ' '}</span>
          </span>
        ),
      },
    },
    { key: 'left', show: running && p?.total !== undefined, tile: { label: 'Time left', icon: Hourglass, value: left.value, hint: p?.left ? `done ${left.hint}, at the pace so far` : left.hint } },
    {
      key: 'last',
      show: running && Boolean(p),
      tile: { label: 'Last result', icon: CircleCheckBig, tone: p?.slow ? 'warn' : 'default', value: p?.lastAt === undefined ? '—' : formatRelative(p.lastAt, now), hint: p?.slow ? 'over twice the longest wait before it' : p?.lastAt === undefined ? 'none yet' : formatDateTime(p.lastAt) },
    },
    { key: 'output', show: running && !p, tile: { label: 'Last output', icon: SquareTerminal, value: job.lastOutputAt === undefined ? '—' : formatRelative(job.lastOutputAt, now), hint: job.lastOutputAt === undefined ? 'nothing yet' : formatDateTime(job.lastOutputAt) } },
    { key: 'ended', show: job.endedAt !== undefined, tile: { label: 'Finished', icon: Clock, value: job.endedAt === undefined ? '' : formatRelative(job.endedAt, now), hint: job.endedAt === undefined ? '' : formatDateTime(job.endedAt) } },
  ]
  return (
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
      {tiles.filter((t) => t.show).map((t, i) => (
        <StatTile key={t.key} {...t.tile} testId={`tile-${t.key}`} className="enter-fade-up" style={stagger(i)} />
      ))}
    </div>
  )
}

/** The log the command writes itself, or what it printed; a switch between them when there are both. */
function LogCard({ job, id }: { job: JobInfo; id: string }) {
  const [want, setWant] = useState<JobSource>()
  const [tail, setTail] = useState(FIRST_TAIL)
  const output = useJobOutput(id, tail, want)
  const { log } = job
  const showing = output.source ?? want ?? (log?.main ? 'log' : 'output')
  const pick = (v: JobSource) => {
    setTail(FIRST_TAIL)
    setWant(v)
  }
  const notes = showing === 'log' ? log?.file : log?.writtenAt === null ? `its log ${log.file} isn’t there yet` : ''
  // the next job of a chain may go on writing to the same file
  const shared = showing === 'log' && log?.writtenAt != null && job.endedAt !== undefined && log.writtenAt > job.endedAt + MIN
  return (
    <Card className="h-[75dvh] min-h-96 gap-3 py-4 lg:h-[calc(100svh-27rem)]" data-testid="job-log">
      <CardHeader className="flex flex-row flex-wrap items-center gap-x-3 gap-y-2 px-4">
        <CardTitle className="flex items-center gap-2 text-sm font-medium max-md:mr-auto">
          <SquareTerminal className="size-4 text-muted-foreground" />
          {showing === 'log' ? 'Log' : 'Output'}
        </CardTitle>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground empty:hidden max-md:order-1 max-md:basis-full" title={showing === 'log' ? log?.file : undefined}>
          {job.stale ? <span className="text-level-warn">Its files don’t answer; SparkMan tries again every minute.</span> : notes}
        </span>
        {log && log.writtenAt !== null && (
          <ToggleGroup type="single" variant="outline" size="sm" value={showing} onValueChange={(v) => v && pick(v as JobSource)} aria-label="What to show">
            <ToggleGroupItem value="log" className="px-3 text-xs data-[state=on]:text-brand">
              Log
            </ToggleGroupItem>
            <ToggleGroupItem value="output" className="px-3 text-xs data-[state=on]:text-brand">
              Command output
            </ToggleGroupItem>
          </ToggleGroup>
        )}
        {shared && <p className="order-2 basis-full text-xs text-level-warn">Written again {formatDuration(log.writtenAt! - job.endedAt!)} after this job ended, so the last lines may be another job’s.</p>}
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col px-4">
        <TerminalView output={output} onLoadMore={tail < FULL_TAIL ? () => setTail(FULL_TAIL) : undefined} />
      </CardContent>
    </Card>
  )
}

function CommandCard({ job }: { job: JobInfo }) {
  const cmd = commandLine(job.command)
  const facts: [string, ReactNode][] = [
    ['Folder', job.cwd ?? '—'],
    ['Job', job.id],
  ]
  return (
    <Card className="gap-3 py-4" data-testid="job-command">
      <CardHeader className="flex flex-row items-center justify-between px-4">
        <CardTitle className="text-sm font-medium">Command</CardTitle>
        <CopyButton value={cmd} label="Copy" toastText="Command copied" />
      </CardHeader>
      <CardContent className="flex flex-col gap-3 px-4">
        <pre className="max-h-64 overflow-auto rounded-md bg-surface-2 px-3 py-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{cmd}</pre>
        <dl className="flex flex-wrap gap-x-8 gap-y-2 text-xs">
          {facts.map(([label, value]) => (
            <div key={label} className="flex min-w-0 gap-2">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 font-mono break-all">{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}

/** One job: how far it is or how it ended, and its log. */
export function JobDetailPage({ id }: { id: string }) {
  const job = useJob(id)
  const now = useNow(1000)
  const j = job.data
  if (job.isSuccess && !j) {
    return (
      <>
        <PageHeader fleetData="jobs" crumbs={[{ label: 'Jobs', to: '/jobs' }, { label: id }]} title="Job not found" />
        <PageBody>
          <EmptyState
            title={`There is no job ${id}`}
            description="Its folder may have been removed."
            action={
              <Button asChild variant="outline">
                <Link to="/jobs">Back to jobs</Link>
              </Button>
            }
          />
        </PageBody>
      </>
    )
  }
  return (
    <>
      <PageHeader
        fleetData="jobs"
        crumbs={[{ label: 'Jobs', to: '/jobs' }, { label: j?.name ?? id }]}
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 break-words">{j?.name ?? id}</span>
            {j && <JobStatePill job={j} />}
          </span>
        }
        description={j?.state === 'running' && j.step ? j.step : undefined}
      />
      <PageBody>
        <QueryState query={job} skeleton={<Skeleton className="h-96 w-full" />}>
          {(d) =>
            d && (
              <>
                <Tiles job={d} now={now} />
                <LogCard job={d} id={id} />
                <CommandCard job={d} />
              </>
            )
          }
        </QueryState>
      </PageBody>
    </>
  )
}
