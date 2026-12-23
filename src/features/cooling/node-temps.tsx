import { Link } from '@tanstack/react-router'
import { memo, useEffect, useMemo, useState, type MouseEvent } from 'react'
import { useTemperatures } from '@/api/hooks'
import type { FleetNode, FleetTemps, NodeTemps, TimeRange } from '@/api/types'
import { NodeStatusDot, STATUS_LABEL } from '@/components/node-status-dot'
import { QueryState } from '@/components/query-state'
import { TimeRangeToggle } from '@/components/time-range-toggle'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { formatClock, formatDateTime, formatTemp, formatWatts } from '@/lib/format'
import { tempValue, type TempUnit } from '@/lib/temp'
import { useTempUnit } from '@/lib/use-temp-unit'
import { COOLING_RANGES } from './cooling-history'
import { abovePath, averageLine, linePath, scaleTicks, tempScale, type Step, type TempScale } from './temps-geometry'

const OVER: Record<TimeRange, string> = { '15m': '15 minutes', '1h': 'hour', '6h': '6 hours', '24h': '24 hours', '7d': '7 days' }

/** small print under a chart: no room for the unit's letter, which the reading above it has */
const deg = (c: number | null | undefined, unit: TempUnit) => (c == null ? '—' : `${tempValue(c, unit)}°`)
/** seconds only where a step is shorter than a minute */
const stepTime = (t: number, range: TimeRange) => (range === '15m' || range === '1h' ? formatClock(t, false) : formatDateTime(t).slice(0, -3))

/**
 * Every node's GPU temperature side by side, shelf by shelf: same time, same scale, and the average of all nodes in each
 * chart, so one that runs hotter than the rest shows. Pointing at a chart reads all of them at that moment; a tap keeps
 * it, to scroll through the others on a phone, until a tap elsewhere.
 */
export function NodeTempsCard({ nodes, fanShelf }: { nodes: FleetNode[]; fanShelf: number }) {
  const [range, setRange] = useState<TimeRange>('24h')
  const temps = useTemperatures(range)
  const [unit] = useTempUnit()
  const ran = temps.data?.nodes.filter((n) => n.avg !== null) ?? []
  const hottest = ran.length > 1 ? ran.reduce((a, b) => (b.avg! > a.avg! ? b : a)) : null
  return (
    <Card className="gap-4 py-4" data-testid="node-temps">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-4 gap-y-3 px-4">
        <div className="space-y-1">
          <CardTitle className="text-sm font-medium">GPU temperature of every node</CardTitle>
          {hottest && (
            <CardDescription data-testid="hottest-node">
              <span className="font-mono text-foreground">{hottest.id}</span> ran hottest over the last {OVER[range]}: {formatTemp(hottest.avg, unit)} on average, {formatTemp(ran.reduce((a, n) => a + n.avg!, 0) / ran.length, unit)} across all nodes.
            </CardDescription>
          )}
        </div>
        <TimeRangeToggle value={range} onChange={setRange} ranges={COOLING_RANGES} />
      </CardHeader>
      <CardContent className="px-4">
        <QueryState query={temps} skeleton={<Skeleton className="h-72 w-full" />}>
          {(data) => <Shelves data={data} nodes={nodes} fanShelf={fanShelf} range={range} />}
        </QueryState>
      </CardContent>
    </Card>
  )
}

function Shelves({ data, nodes, fanShelf, range }: { data: FleetTemps; nodes: FleetNode[]; fanShelf: number; range: TimeRange }) {
  /** the moment under the pointer, in every chart at once; a time, so it stays the same moment as new readings push it left */
  const [moment, setMoment] = useState<number | null>(null)
  const at = moment === null || !data.t.includes(moment) ? null : data.t.indexOf(moment)
  const reading = moment !== null
  useEffect(() => {
    if (!reading) return
    const away = (e: globalThis.MouseEvent) => {
      if (!(e.target as Element).closest('[data-temp-chart]')) setMoment(null)
    }
    document.addEventListener('click', away)
    return () => document.removeEventListener('click', away)
  }, [reading])
  const { all, scale } = useMemo(() => {
    const lines = data.nodes.map((n) => n.steps)
    return { all: averageLine(lines), scale: tempScale(lines) }
  }, [data])
  const shelves = [...new Set(nodes.map((n) => n.rack.shelf))].sort((a, b) => a - b).map((shelf) => ({ shelf, nodes: nodes.filter((n) => n.rack.shelf === shelf).sort((a, b) => a.rack.slot - b.rack.slot) }))
  // the longest shelf fits in one row where there is room, and the other shelves keep its columns
  const longest = Math.max(...shelves.map((s) => s.nodes.length))
  const columns = `repeat(auto-fill, minmax(max(8.5rem, calc((100% - ${longest - 1}rem) / ${longest} - 1px)), 1fr))`
  return (
    <div className="space-y-5">
      {shelves.map((s) => (
        <section key={s.shelf} aria-label={`Shelf ${s.shelf}`} className="space-y-2">
          {shelves.length > 1 && (
            <h3 className="text-xs text-muted-foreground">
              Shelf {s.shelf}
              {s.shelf === fanShelf && ' · front fans'}
            </h3>
          )}
          <div className="grid gap-4" style={{ gridTemplateColumns: columns }}>
            {s.nodes.map((n) => (
              <NodeTile key={n.id} node={n} temps={data.nodes.find((x) => x.id === n.id)} t={data.t} all={all} scale={scale} range={range} at={at} onAt={(i) => setMoment(i === null ? null : data.t[i])} />
            ))}
          </div>
        </section>
      ))}
      <p className="text-xs text-muted-foreground">
        The charts share one scale and the same time. The gray line is the average of all nodes; the shaded part is how much hotter a node ran. High is the highest single reading, W the average GPU power.
      </p>
    </div>
  )
}

function NodeTile({ node, temps, t, all, scale, range, at, onAt }: { node: FleetNode; temps?: NodeTemps; t: number[]; all: Step[]; scale: TempScale; range: TimeRange; at: number | null; onAt: (at: number | null) => void }) {
  const [unit] = useTempUnit()
  const then = at === null ? null : (temps?.steps[at] ?? null)
  return (
    <div className="min-w-0 space-y-1" data-testid="temp-tile" data-node={node.id}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          {node.status !== 'online' && <NodeStatusDot status={node.status} />}
          <Link to="/nodes/$nodeId" params={{ nodeId: node.id }} search={range === '15m' ? {} : { range }} className="truncate font-mono text-xs hover:underline">
            {node.id}
          </Link>
        </span>
        <span className="shrink-0 font-mono text-sm font-medium tabular-nums" data-testid="tile-temp">
          {at !== null ? formatTemp(then, unit) : node.live ? formatTemp(node.live.gpuTempC, unit) : <span className="text-xs font-normal text-muted-foreground">{STATUS_LABEL[node.status]}</span>}
        </span>
      </div>
      <TempChart steps={temps?.steps ?? []} all={all} scale={scale} at={at} onAt={onAt} label={`${node.id}: average ${formatTemp(temps?.avg, unit)}, high ${formatTemp(temps?.high, unit)} over the last ${OVER[range]}`} />
      <div className="flex justify-between gap-2 font-mono text-[10px] whitespace-nowrap text-muted-foreground tabular-nums" data-testid="tile-facts">
        {at !== null && t[at] !== undefined ? (
          <>
            <span>{stepTime(t[at], range)}</span>
            <span>all {deg(all[at], unit)}</span>
          </>
        ) : (
          <>
            <span>avg {deg(temps?.avg, unit)}</span>
            <span>high {deg(temps?.high, unit)}</span>
            <span>{formatWatts(temps?.powerW)}</span>
          </>
        )}
      </div>
    </div>
  )
}

function TempChart({ steps, all, scale, at, onAt, label }: { steps: Step[]; all: Step[]; scale: TempScale; at: number | null; onAt: (at: number | null) => void; label: string }) {
  const [unit] = useTempUnit()
  const last = Math.max(1, all.length - 1)
  const point = (e: MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    onAt(Math.min(last, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * last))))
  }
  const value = at === null ? null : (steps[at] ?? null)
  return (
    <div className="flex h-20 gap-1">
      <div className="relative w-5 shrink-0 font-mono text-[9px] text-muted-foreground/80" aria-hidden>
        {scaleTicks(scale, unit).map((k) => (
          <span key={k.label} className="absolute right-0 -translate-y-1/2" style={{ top: `${scale.y(k.c)}%` }}>
            {k.label}
          </span>
        ))}
      </div>
      <div
        className="relative min-w-0 flex-1 touch-pan-y"
        role="img"
        aria-label={label}
        data-testid="temp-chart"
        data-temp-chart
        // a finger that only scrolls past reads nothing; after a tap it can slide along the chart
        onPointerMove={(e) => (e.pointerType !== 'touch' || at !== null) && point(e)}
        onClick={point}
        onPointerLeave={(e) => e.pointerType !== 'touch' && onAt(null)}
      >
        <Lines steps={steps} all={all} scale={scale} ticks={scaleTicks(scale, unit).map((k) => k.c).join()} />
        {at !== null && (
          <>
            <span className="absolute inset-y-0 w-px bg-border" style={{ left: `${(at / last) * 100}%` }} data-testid="temp-cursor" />
            {value !== null && <span className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-(--power) ring-2 ring-card" style={{ left: `${(at / last) * 100}%`, top: `${scale.y(value)}%` }} />}
          </>
        )}
      </div>
    </div>
  )
}

/** the drawing itself, left alone while the pointer moves */
const Lines = memo(function Lines({ steps, all, scale, ticks }: { steps: Step[]; all: Step[]; scale: TempScale; ticks: string }) {
  const width = Math.max(1, all.length - 1)
  return (
    <svg viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ticks.split(',').map((c) => (
        <line key={c} x1={0} x2={width} y1={scale.y(Number(c))} y2={scale.y(Number(c))} stroke="var(--border)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      ))}
      <path d={abovePath(steps, all, scale.y)} fill="var(--power)" fillOpacity={0.3} />
      <path d={linePath(all, scale.y)} stroke="var(--muted-foreground)" strokeOpacity={0.7} strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <path d={linePath(steps, scale.y)} stroke="var(--power)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  )
})
