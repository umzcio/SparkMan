import { Link } from '@tanstack/react-router'
import { Boxes, Clock, Gauge, Hourglass, MemoryStick, Play, Recycle, ScrollText, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { useDeploymentHistory, useDeployments, useLaunchers } from '@/api/hooks'
import type { Deployment, DeploymentHistory, Launcher, TimeRange } from '@/api/types'
import { LiveBadge } from '@/components/live-badge'
import { MetricChart } from '@/components/metric-chart'
import { NodesChain } from '@/components/nodes-chain'
import { PageBody, PageHeader } from '@/components/page-header'
import { EmptyState, QueryState } from '@/components/query-state'
import { StatTile } from '@/components/stat-tile'
import { Ticker } from '@/components/ticker'
import { TimeRangeToggle } from '@/components/time-range-toggle'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { formatCompact, formatDateTime, formatDuration, formatNumber, formatPercent, formatTokS } from '@/lib/format'
import { stagger } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { DeploymentStatusText } from './deployment-status'
import { LauncherLogSheet } from './launchers'
import { TroubleCard } from './trouble-card'

const DASH = '—'
const count = (v: number | null | undefined) => (v == null ? DASH : formatNumber(v))
const seconds = (v: number | null | undefined) => (v == null ? DASH : formatDuration(v * 1000))

function Tiles({ d, h, range }: { d: Deployment | undefined; h: DeploymentHistory; range: TimeRange }) {
  const t = h.totals
  const over = `in ${range}`
  const queue = [
    d?.waiting == null ? 'requests' : `${formatNumber(d.waiting)} waiting`,
    d?.background ? `${formatNumber(d.background)} background` : null,
    t.requests === null ? null : `${formatCompact(t.requests)} finished ${over}`,
  ]
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
      <StatTile
        className="enter-fade-up" style={stagger(0)} testId="tile-tps" label="Throughput" icon={Gauge} tone="brand"
        value={<Ticker value={d && d.tokensPerSecFrom !== 'pending' ? d.tokensPerSec : null} format={(v) => (v == null ? DASH : formatCompact(v))} />}
        hint={t.generatedTokens === null ? 'tok/s, all requests together' : `tok/s · ${formatCompact(t.generatedTokens)} tokens ${over}`}
      />
      <StatTile
        className="enter-fade-up" style={stagger(1)} testId="tile-running" label="Running" icon={Play}
        value={<Ticker value={d?.running ?? null} format={count} />}
        hint={queue.filter(Boolean).join(' · ')}
      />
      <StatTile
        className="enter-fade-up" style={stagger(2)} testId="tile-kv" label="KV cache" icon={MemoryStick}
        value={<Ticker value={d?.kvPct ?? null} format={(v) => formatPercent(v)} />}
        hint="held by requests now"
      />
      <StatTile
        className="enter-fade-up" style={stagger(3)} testId="tile-cache" label="Cache hits" icon={Recycle}
        value={formatPercent(t.cacheHitPct)}
        hint={t.promptTokens === null ? 'not reported by this engine' : `of ${formatCompact(t.promptTokens)} prompt tokens ${over}`}
      />
      <StatTile
        className="enter-fade-up" style={stagger(4)} testId="tile-draft" label="Drafts kept" icon={Sparkles}
        value={formatPercent(t.draftAcceptPct)}
        hint={t.draftedTokens === null ? 'no speculative decoding reported' : `of ${formatCompact(t.draftedTokens)} drafted tokens ${over}`}
      />
      <StatTile
        className="enter-fade-up" style={stagger(5)} testId="tile-ttft" label="First token" icon={Clock}
        value={seconds(t.ttftSec)}
        hint={`average ${over}, waiting included`}
      />
    </div>
  )
}

function Charts({ d, h, range }: { d: Deployment | undefined; h: DeploymentHistory; range: TimeRange }) {
  const { points } = h
  const now = (v: number | null | undefined, format: (v: number | null) => string) => <Ticker value={v ?? null} format={format} />
  const pct = { domain: [0, 100] as [number, number], format: (v: number) => formatPercent(v) }
  const plain = { format: (v: number) => formatCompact(v) }
  // a chart only for what this engine reports
  const charts = [
    { key: 'tokensPerSec' as const, title: 'Throughput (tok/s)', label: 'Generated', icon: Gauge, color: 'var(--gpu)', ...plain, current: now(d?.tokensPerSecFrom === 'pending' ? null : d?.tokensPerSec, formatTokS) },
    { key: 'running' as const, title: 'Requests running', label: 'Running', icon: Play, color: 'var(--level-info)', ...plain, current: now(d?.running, count) },
    { key: 'waiting' as const, title: 'Requests waiting', label: 'Waiting', icon: Hourglass, color: 'var(--power)', ...plain, current: now(d?.waiting, count) },
    { key: 'kvPct' as const, title: 'KV cache', label: 'Held by requests', icon: MemoryStick, color: 'var(--memory)', ...pct, current: now(d?.kvPct, (v) => formatPercent(v)) },
    { key: 'cacheHitPct' as const, title: 'Prompt cache hits', label: 'From cache', icon: Recycle, color: 'var(--cpu)', ...pct },
    { key: 'draftAcceptPct' as const, title: 'Drafts kept', label: 'Kept', icon: Sparkles, color: 'var(--gpu)', ...pct },
    { key: 'ttftSec' as const, title: 'Time to first token', label: 'Average', icon: Clock, color: 'var(--level-info)', format: seconds },
  ].filter((c) => points.some((p) => p[c.key] !== null))
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {charts.map(({ key, label, color, ...c }, i) => (
        <MetricChart key={key} {...c} data={points} range={range} className="enter-fade-up" style={stagger(i)} series={[{ key, label, color }]} />
      ))}
      {/* fills the row the charts leave open */}
      <TroubleCard history={h} className={cn('md:col-span-2', charts.length % 3 !== 1 && 'xl:col-span-3')} />
    </div>
  )
}

/** One deployment (or launcher, running or not): what its engine is doing, and how that went over time. */
export function DeploymentDetailPage({ id, range, onRange }: { id: string; range: TimeRange; onRange: (r: TimeRange) => void }) {
  const deployments = useDeployments()
  const launchers = useLaunchers()
  const history = useDeploymentHistory(id, range)
  const [logOf, setLogOf] = useState<Launcher | null>(null)
  const d = deployments.data?.find((x) => x.id === id)
  const l = launchers.data?.find((x) => x.id === id)
  const known = deployments.isSuccess && launchers.isSuccess && history.isSuccess
  const crumbs = [{ label: 'AI Gateway', to: '/gateway' as const }, { label: 'Deployments', to: '/deployments' as const }, { label: d?.displayName ?? l?.name ?? id }]

  if (known && !d && !l && history.data.since === null) {
    return (
      <>
        <PageHeader fleetData="deployments" crumbs={crumbs} title="Deployment not found" />
        <PageBody>
          <EmptyState
            title={`Nothing called “${id}” is deployed, and there is no history of it`}
            description="Its launcher may have been removed, or the server moved to another node."
            action={
              <Button asChild variant="outline">
                <Link to="/deployments">Back to deployments</Link>
              </Button>
            }
          />
        </PageBody>
      </>
    )
  }

  const facts = [
    d?.engine ?? null, d && d.model !== d.displayName ? d.model : null, d?.quant || null, d ? `:${d.port}` : null,
    d?.contextLength ? `${formatCompact(d.contextLength)} context` : null, d ? `since ${formatDateTime(d.createdAt)}` : null,
  ].filter(Boolean)
  // these have no metrics for SparkMan to read
  const silent = d?.engine === 'Ollama' || d?.engine === 'llama-swap'
  const chains = d ? d.replicas.map((r) => r.nodeIds) : l ? [l.nodeIds] : []
  return (
    <>
      <PageHeader
        fleetData="deployments"
        crumbs={crumbs}
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="grid size-10 place-items-center rounded-xl border bg-card">
              <Boxes className="size-5" />
            </span>
            <span className="min-w-0 break-words">{d?.displayName ?? l?.name ?? id}</span>
            {(d || known) && (
              <Badge variant="outline">
                <DeploymentStatusText status={d?.status ?? 'stopped'} />
              </Badge>
            )}
          </span>
        }
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {facts.length > 0 && <span className="font-mono text-xs">{facts.join(' · ')}</span>}
            {chains.map((ids) => (
              <NodesChain key={ids.join()} ids={ids} linked />
            ))}
          </span>
        }
        actions={
          <>
            <LiveBadge live />
            <TimeRangeToggle value={range} onChange={onRange} />
            {l && (
              <Button size="sm" variant="outline" onClick={() => setLogOf(l)}>
                <ScrollText />
                Show log
              </Button>
            )}
          </>
        }
      />
      <PageBody>
        <QueryState
          query={history}
          skeleton={
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-56" />
              ))}
            </div>
          }
        >
          {(h) =>
            silent ? (
              <EmptyState
                title={`${d.engine} doesn’t publish its queue, cache or speed`}
                description="What it served through the gateway is on the Usage page."
                action={
                  <Button asChild variant="outline">
                    <Link to="/usage">Open usage</Link>
                  </Button>
                }
              />
            ) : h.points.some((p) => p.running !== null || p.tokensPerSec !== null) ? (
              <>
                <Tiles d={d} h={h} range={range} />
                <Charts d={d} h={h} range={range} />
                <p className="text-xs text-muted-foreground">
                  From the engine’s own metrics, read every 15 s, so traffic that skips the gateway counts too. Lines are averages; a shaded band runs from the lowest to the highest reading in each step.
                  {d?.background != null && ' Background tasks are the server’s own: after a chat reply it prepares the next turn while no request needs it. They don’t count as requests here.'}
                  {h.since !== null && ` History is kept for 30 days and starts ${formatDateTime(h.since)}.`}
                </p>
              </>
            ) : (
              <EmptyState
                title={h.since === null ? 'No history yet' : 'Not serving in this range'}
                description={
                  h.since === null
                    ? 'Its queue, KV cache, speed, cache hits and failures show here from the first minute it serves.'
                    : `Pick a longer range to see when it last ran. Its history starts ${formatDateTime(h.since)}.`
                }
              />
            )
          }
        </QueryState>
      </PageBody>
      <LauncherLogSheet launcher={logOf} onClose={() => setLogOf(null)} />
    </>
  )
}
