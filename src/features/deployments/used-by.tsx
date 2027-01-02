import { Link } from '@tanstack/react-router'
import { Activity, Copy, Gauge, MoonStar, Sparkles, SquareTerminal, UsersRound, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Deployment, DeploymentCaller, DeploymentUse, DeploymentWork } from '@/api/types'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { formatNumber, formatRelative } from '@/lib/format'
import { doneText, finishText, leftText } from '@/lib/jobs'
import { cn } from '@/lib/utils'
import { copyText } from './copy'
import { span } from './data'

/** jobs and names shown before "+ n more" */
const JOBS = 2
const NAMES = 3
/** someone whose last request ended this recently is still at it */
const NOW_MS = 120_000

/** one thing about a model with its icon: who uses it, or what it is doing instead of serving */
export function Fact({ icon: Icon, tone, spin, children }: { icon: LucideIcon; tone?: string; spin?: boolean; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-3">
      <span className={cn('grid size-7 shrink-0 place-items-center rounded-md border bg-surface-2 text-muted-foreground', tone)}>
        <Icon className={cn('size-3.5', spin && 'motion-safe:animate-spin')} />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

function CopyName({ model }: { model: string }) {
  return (
    <button
      type="button"
      onClick={() => void copyText(model)}
      title="Copy the model name for your client"
      className="inline-flex max-w-full items-center gap-1.5 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <span className="truncate">{model}</span>
      <Copy className="size-3 shrink-0" />
    </button>
  )
}

const WORK_ICON: Record<DeploymentWork['kind'], LucideIcon> = { job: SquareTerminal, suite: Gauge, bench: Gauge, showcase: Sparkles }

function Work({ w, now }: { w: DeploymentWork; now: number }) {
  const p = w.progress
  const name = 'line-clamp-2 text-left text-sm leading-snug break-words'
  return (
    <Fact icon={WORK_ICON[w.kind]}>
      {w.jobId ? (
        <Link to="/jobs/$jobId" params={{ jobId: w.jobId }} className={cn(name, 'hover:underline')} title={w.name}>
          {w.name}
        </Link>
      ) : w.kind === 'job' ? (
        <span className={name}>{w.name}</span>
      ) : (
        <Link to="/benchmarks" search={{ view: w.kind === 'suite' ? 'run' : w.kind === 'bench' ? 'benches' : 'showcase' }} className={cn(name, 'hover:underline')} title={w.name}>
          {w.name}
        </Link>
      )}
      {p?.total ? (
        <>
          <Progress value={(100 * p.done) / p.total} aria-label="Results in" className="mt-2 h-1.5 [&>[data-slot=progress-indicator]]:bg-brand" />
          <div className="mt-1.5 flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
            <span className="font-mono">{doneText(p)}</span>
            {p.left && <span title={`Done ${finishText(p.left, now)}`}>{leftText(p.left)} left</span>}
          </div>
        </>
      ) : (
        <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
          {p ? `${doneText(p)} · ` : ''}running for {span(now - w.startedAt)}
        </div>
      )}
    </Fact>
  )
}

const perHour = (n: number) => `${formatNumber(n)} request${n === 1 ? '' : 's'}/h`

function Name({ name, requests, lastAt, now }: Pick<DeploymentCaller, 'name' | 'requests' | 'lastAt'> & { now: number }) {
  return (
    <li className="flex items-baseline justify-between gap-3">
      <span className="inline-flex min-w-0 items-center gap-1.5 text-sm">
        <span className={cn('size-1.5 shrink-0 rounded-full', now - lastAt < NOW_MS ? 'bg-brand' : 'bg-muted-foreground/60')} aria-hidden />
        <span className="truncate" title={name}>
          {name}
        </span>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {perHour(requests)} · {formatRelative(lastAt, now)}
      </span>
    </li>
  )
}

function People({ d, use, now }: { d: Deployment; use: DeploymentUse; now: number }) {
  // what skipped the gateway has no name; a job on the model explains it
  const direct = use.work.length ? null : use.direct
  const more = use.callers.slice(NAMES)
  if (!use.callers.length && !direct) return null
  return (
    <Fact icon={UsersRound} tone="border-brand/30 bg-brand/5 text-brand">
      <ul className="space-y-0.5">
        {use.callers.slice(0, NAMES).map((c) => (
          <Name key={c.keyId} {...c} now={now} />
        ))}
        {more.length > 0 && (
          <li className="text-xs text-muted-foreground tabular-nums" title={more.map((c) => `${c.name}: ${perHour(c.requests)}`).join('\n')}>
            + {more.length} more
          </li>
        )}
        {direct && <Name name="Direct to engine" {...direct} now={now} />}
      </ul>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <CopyName model={d.gatewayName ?? d.model} />
        {d.decodeTokensPerSec != null && (
          <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums" title="How fast one request generates, from the last 20 streamed requests through the gateway">
            {Math.round(d.decodeTokensPerSec)} tok/s per chat
          </span>
        )}
      </div>
    </Fact>
  )
}

/** Who or what a model is up for: people through the gateway, jobs, or nobody. `use` is null when that couldn't be loaded. */
export function UsedBy({ d, use, now }: { d: Deployment; use: DeploymentUse | null | undefined; now: number }) {
  if (use === undefined) return <Skeleton className="h-9 w-full max-w-64" />
  if (use === null) return <span className="text-xs text-muted-foreground">Couldn’t load who uses it</span>
  const people = use.callers.length > 0 || (use.direct !== null && !use.work.length)
  const more = use.work.slice(JOBS)
  if (people || use.work.length) {
    return (
      <div className="flex flex-col gap-3">
        {people && <People d={d} use={use} now={now} />}
        {use.work.slice(0, JOBS).map((w) => (
          <Work key={w.id} w={w} now={now} />
        ))}
        {more.length > 0 && (
          <div className="pl-10 text-xs text-muted-foreground" title={more.map((w) => w.name).join('\n')}>
            + {more.length} more job{more.length === 1 ? '' : 's'}
          </div>
        )}
      </div>
    )
  }
  // a request in progress shows who sent it once it is done
  const busy = (d.running ?? 0) > 0
  return (
    <Fact icon={busy ? Activity : MoonStar} tone={busy ? 'border-brand/30 bg-brand/5 text-brand' : undefined}>
      <div className="text-sm">
        {busy ? 'In use' : d.running == null ? 'Nobody through the gateway' : 'Nobody right now'}
        <span className="text-xs text-muted-foreground tabular-nums">{busy ? ` · first request${d.running === 1 ? '' : 's'} in over an hour` : use.lastUsedAt ? ` · last used ${formatRelative(use.lastUsedAt, now)}` : ''}</span>
      </div>
      <div className="mt-1.5">
        <CopyName model={d.gatewayName ?? d.model} />
      </div>
    </Fact>
  )
}
