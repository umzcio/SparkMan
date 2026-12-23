import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { useJobs } from '@/api/hooks'
import type { EndedJobState, Job, JobList } from '@/api/types'
import { LiveBadge } from '@/components/live-badge'
import { PageBody, PageHeader } from '@/components/page-header'
import { EmptyState, QueryState } from '@/components/query-state'
import { StatusLine } from '@/components/status-line'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useJobsStatus } from '@/features/status/page-status'
import { formatDateTime, formatNumber } from '@/lib/format'
import { doneText, JOB_PAGE } from '@/lib/jobs'
import { useNow } from '@/lib/use-now'
import { jobDuration, timeLeft } from './format'
import { ProgressCell } from './job-progress'
import { JobStatePill } from './job-state'

export interface JobsFilter {
  q?: string
  project?: string
  result?: EndedJobState
  show?: number
}

const RESULTS: { value: EndedJobState; label: string }[] = [
  { value: 'done', label: 'Done' },
  { value: 'failed', label: 'Failed' },
  { value: 'stopped', label: 'Stopped' },
  { value: 'lost', label: 'Lost' },
]

function JobName({ job }: { job: Job }) {
  return (
    <Link to="/jobs/$jobId" params={{ jobId: job.id }} className="font-medium break-words hover:underline">
      {job.name}
    </Link>
  )
}

function RunningJobs({ jobs, now }: { jobs: Job[]; now: number }) {
  return (
    <section aria-labelledby="running-heading" className="flex flex-col gap-3">
      <h2 id="running-heading" className="text-sm font-medium">
        Running
      </h2>
      {jobs.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground" data-testid="none-running">
          Nothing is running.
        </p>
      ) : (
        <Card className="py-0">
          <Table className="md:table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead>Job</TableHead>
                <TableHead className="w-56">Progress</TableHead>
                <TableHead className="w-48">Time left</TableHead>
                <TableHead className="w-44">Running for</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.map((j) => {
                const left = timeLeft(j.progress, now)
                return (
                  <TableRow key={j.id} data-testid="job-running">
                    <TableCell className="whitespace-normal">
                      <JobName job={j} />
                      {j.step && <div className="text-xs">{j.step}</div>}
                      {/* what it printed last, unless something says more about where it is */}
                      {j.lastLine && !j.step && !j.progress && (
                        <div className="truncate font-mono text-xs font-normal text-muted-foreground" title={j.lastLine}>
                          {j.lastLine}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <ProgressCell job={j} now={now} />
                    </TableCell>
                    <TableCell className="tabular-nums">
                      <div>
                        <div className="font-mono text-sm">{left.value}</div>
                        {left.hint && <div className="text-xs text-muted-foreground">{left.hint}</div>}
                      </div>
                    </TableCell>
                    <TableCell className="tabular-nums">
                      <div>
                        <div className="font-mono text-sm">{jobDuration(j, now)}</div>
                        <div className="text-xs text-muted-foreground">since {formatDateTime(j.startedAt)}</div>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </Card>
      )}
    </section>
  )
}

/** What is typed, handed on once typing pauses. */
function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value)
  const sent = useRef(value)
  const latest = useRef(onChange)
  useEffect(() => {
    latest.current = onChange
  })
  // changed from outside (Clear, the back button), not the echo of what was typed
  useEffect(() => {
    if (value === sent.current) return
    sent.current = value
    setText(value)
  }, [value])
  useEffect(() => {
    const t = setTimeout(() => {
      const q = text.trim()
      if (q === sent.current) return
      sent.current = q
      latest.current(q)
    }, 250)
    return () => clearTimeout(t)
  }, [text])
  return <Input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search name, command, id" aria-label="Search finished jobs" className="h-8 w-72 max-md:w-full" />
}

function FinishedJobs({ list, filter, onFilter, now }: { list: JobList; filter: JobsFilter; onFilter: (f: JobsFilter) => void; now: number }) {
  const { finished, matching, total, projects } = list
  const filtering = Boolean(filter.q || filter.project || filter.result)
  // a new filter starts from the first page again
  const set = (patch: JobsFilter) => onFilter({ ...filter, show: undefined, ...patch })
  return (
    <section aria-labelledby="finished-heading" className="flex flex-col gap-3">
      <h2 id="finished-heading" className="text-sm font-medium">
        Finished
      </h2>
      <div className="flex flex-wrap items-center gap-2" role="search" aria-label="Filter finished jobs">
        <SearchBox value={filter.q ?? ''} onChange={(q) => set({ q: q || undefined })} />
        <Select value={filter.project ?? 'all'} onValueChange={(v) => set({ project: v === 'all' ? undefined : v })}>
          <SelectTrigger size="sm" className="w-44" aria-label="Project">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All projects</SelectItem>
            {projects.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
                <span className="text-xs text-muted-foreground tabular-nums">{p.jobs}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filter.result ?? 'all'} onValueChange={(v) => set({ result: v === 'all' ? undefined : (v as EndedJobState) })}>
          <SelectTrigger size="sm" className="w-36" aria-label="Result">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All results</SelectItem>
            {RESULTS.map((r) => (
              <SelectItem key={r.value} value={r.value}>
                {r.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {filtering && (
          <Button variant="ghost" size="sm" onClick={() => onFilter({})}>
            Clear
          </Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums" data-testid="finished-count">
          {filtering ? `${formatNumber(matching)} of ${formatNumber(total)} jobs` : `${formatNumber(total)} jobs`}
        </span>
      </div>
      {finished.length === 0 ? (
        <EmptyState title={filtering ? 'No finished job matches' : 'Nothing has finished yet'} />
      ) : (
        <Card className="py-0">
          <Table className="md:table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead>Job</TableHead>
                <TableHead className="w-56">Result</TableHead>
                <TableHead className="w-48">Finished</TableHead>
                <TableHead className="w-44">Took</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {finished.map((j) => (
                <TableRow key={j.id} data-testid="job-row" data-state={j.state}>
                  <TableCell className="whitespace-normal">
                    <JobName job={j} />
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <JobStatePill job={j} />
                      {j.progress && <span className="font-mono text-xs text-muted-foreground tabular-nums">{doneText(j.progress)}</span>}
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">{j.endedAt === undefined ? '—' : formatDateTime(j.endedAt)}</TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">{jobDuration(j, now)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      {matching > finished.length && (
        <Button variant="outline" size="sm" className="self-center" onClick={() => onFilter({ ...filter, show: finished.length + JOB_PAGE })}>
          Show {formatNumber(Math.min(JOB_PAGE, matching - finished.length))} more
        </Button>
      )}
    </section>
  )
}

/** Every job started with `pnpm job run`: what is running and how far it is, then what has finished. */
export function JobsPage({ filter, onFilter }: { filter: JobsFilter; onFilter: (f: JobsFilter) => void }) {
  const status = useJobsStatus()
  const jobs = useJobs({ text: filter.q, project: filter.project, state: filter.result, limit: filter.show })
  const now = useNow(1000)
  return (
    <>
      <PageHeader fleetData="jobs" crumbs={[{ label: 'SparkMan', to: '/' }, { label: 'Jobs' }]} title="Jobs" description={<StatusLine items={status} />} actions={<LiveBadge live />} />
      <PageBody>
        <QueryState
          query={jobs}
          skeleton={<Skeleton className="h-96 w-full" />}
          isEmpty={(l) => l.running.length + l.total === 0}
          empty={
            <EmptyState
              title="No jobs yet"
              description={
                <>
                  Start long commands on the SparkMan host with <code className="font-mono text-xs">pnpm -s job run --name "…" -- &lt;command&gt;</code> and
                  watch them here.
                </>
              }
            />
          }
        >
          {(l) => (
            <>
              <RunningJobs jobs={l.running} now={now} />
              <FinishedJobs list={l} filter={filter} onFilter={onFilter} now={now} />
            </>
          )}
        </QueryState>
      </PageBody>
    </>
  )
}
