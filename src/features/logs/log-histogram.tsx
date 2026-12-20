import { ChevronDown } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import { useState } from 'react'
import { Bar, BarChart, ReferenceArea, XAxis, YAxis } from 'recharts'
import type { Incident, LogIncidentBand, LogQueryResult, TimeRange } from '@/api/types'
import { Card } from '@/components/ui/card'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatClock, formatDateTime, formatDuration, formatNumber, formatTimeTick } from '@/lib/format'
import { cn } from '@/lib/utils'

const LEVELS = [
  { key: 'error', label: 'Error', color: 'var(--level-error)' },
  { key: 'warn', label: 'Warn', color: 'var(--level-warn)' },
  { key: 'info', label: 'Info', color: 'var(--level-info)' },
  { key: 'debug', label: 'Debug', color: 'var(--level-debug)' },
] as const

const RANGE_LABEL: Record<TimeRange, string> = { '15m': 'Last 15 minutes', '1h': 'Last hour', '6h': 'Last 6 hours', '24h': 'Last 24 hours', '7d': 'Last 7 days' }
const config: ChartConfig = Object.fromEntries(LEVELS.map((l) => [l.key, { label: l.label, color: l.color }]))

/** The incidents whose bands overlap the bucket starting at t, shortest first (the most specific one). */
function covering(bands: LogIncidentBand[], t: number, width: number): LogIncidentBand[] {
  return bands.filter((b) => b.from < t + width && b.to >= t).sort((a, b) => a.to - a.from - (b.to - b.from))
}

function IncidentList({ bands, incidents, onPick }: { bands: LogIncidentBand[]; incidents: Incident[]; onPick: (i: Incident) => void }) {
  const [open, setOpen] = useState(false)
  const rows = bands
    .map((b) => incidents.find((i) => i.id === b.id))
    .filter((i): i is Incident => i !== undefined)
    .sort((a, b) => b.startedAt - a.startedAt)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" data-testid="incidents-trigger" className="flex items-center gap-1.5 rounded text-level-error outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">
          <span className="size-2 rounded-full border border-level-error" />
          Incidents {bands.length}
          <ChevronDown className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-0 p-1" data-testid="incidents-list">
        {rows.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">These incidents are no longer listed.</p>}
        <ul>
          {rows.map((i) => (
            <li key={i.id}>
              <button
                type="button"
                data-testid="incident-pick"
                onClick={() => {
                  setOpen(false)
                  onPick(i)
                }}
                className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:bg-muted"
              >
                <span className="flex w-full items-center gap-2">
                  <span className={cn('size-1.5 shrink-0 rounded-full', i.severity === 'critical' ? 'bg-level-error' : 'bg-level-warn')} aria-hidden />
                  <span className="min-w-0 flex-1 truncate font-medium">{i.title}</span>
                  <span className={cn('shrink-0 text-xs', i.status === 'ongoing' ? 'text-level-warn' : 'text-muted-foreground')}>
                    {i.status === 'ongoing' ? 'open' : formatDuration((i.resolvedAt ?? i.startedAt) - i.startedAt)}
                  </span>
                </span>
                <span className="pl-3.5 font-mono text-xs text-muted-foreground">
                  {i.nodeId ?? 'fleet'} · {formatDateTime(i.startedAt)} – {i.resolvedAt !== null ? formatClock(i.resolvedAt, false) : 'now'}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p className="border-t px-2 pt-1.5 pb-1 text-xs text-muted-foreground">Pick one to show the logs from its time window.</p>
      </PopoverContent>
    </Popover>
  )
}

export function LogHistogram({
  result,
  range,
  around,
  windowed = false,
  incidents = [],
  onPickIncident,
  compact = false,
}: {
  result: LogQueryResult
  range: TimeRange
  around?: number
  /** the query covers an incident's window, not the range */
  windowed?: boolean
  incidents?: Incident[]
  onPickIncident?: (i: Incident) => void
  compact?: boolean
}) {
  const width = result.histogram.length > 1 ? result.histogram[1].t - result.histogram[0].t : 1
  const reduce = useReducedMotion()
  // bars grow in once; live refreshes then update in place
  const [intro, setIntro] = useState(!reduce)
  const [hover, setHover] = useState<number | null>(null)
  const span = around !== undefined ? `±60 s around ${formatDateTime(around)}` : windowed ? `${formatDateTime(result.from)} – ${formatDateTime(result.to)}` : RANGE_LABEL[range]
  const tickRange: TimeRange = result.to - result.from > 36 * 3_600_000 ? '7d' : '1h'
  const pick = (index: unknown) => {
    const t = result.histogram[Number(index)]?.t
    if (t === undefined || !onPickIncident) return
    const band = covering(result.bands, t, width)[0]
    const inc = band && incidents.find((i) => i.id === band.id)
    if (inc) onPickIncident(inc)
  }
  const overBand = hover !== null && result.histogram[hover] !== undefined && covering(result.bands, result.histogram[hover].t, width).length > 0
  return (
    <Card className="gap-2 py-4" data-testid="log-histogram">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 text-sm">
        <span>
          <span className="font-mono font-semibold tabular-nums">{formatNumber(result.total)}</span> <span className="text-muted-foreground">lines · {span} · newest first</span>
        </span>
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {LEVELS.map((l) => (
            <span key={l.key} className="flex items-center gap-1.5">
              <span className="size-2 rounded-[2px]" style={{ background: l.color }} />
              {l.label}
            </span>
          ))}
          {result.bands.length > 0 &&
            (onPickIncident ? (
              <IncidentList bands={result.bands} incidents={incidents} onPick={onPickIncident} />
            ) : (
              <span className="flex items-center gap-1.5 text-level-error">
                <span className="size-2 rounded-full border border-level-error" />
                Incidents {result.bands.length}
              </span>
            ))}
        </div>
      </div>
      <ChartContainer config={config} className={cn('aspect-auto w-full px-2', overBand && onPickIncident && 'cursor-pointer')} style={{ height: compact ? 96 : 140 }}>
        <BarChart
          data={result.histogram}
          margin={{ top: 18, right: 8, left: 8, bottom: 0 }}
          barCategoryGap={1}
          onClick={(s) => pick(s?.activeTooltipIndex)}
          onMouseMove={(s) => setHover(s?.activeTooltipIndex == null ? null : Number(s.activeTooltipIndex))}
          onMouseLeave={() => setHover(null)}
        >
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={[result.from, result.to]}
            tickFormatter={(t: number) => formatTimeTick(t, tickRange)}
            tickLine={false}
            axisLine={false}
            minTickGap={48}
            fontSize={11}
          />
          <YAxis hide />
          {result.bands.map((b) => (
            <ReferenceArea
              key={b.id}
              x1={b.from}
              x2={Math.max(b.to, b.from + width)}
              fill="var(--level-error)"
              fillOpacity={0.12}
              stroke="var(--level-error)"
              strokeOpacity={0.35}
              ifOverflow="hidden"
              // several bands' labels pile up on each other; the tooltip and the incidents list name them instead
              label={result.bands.length === 1 ? { value: `● Incident · ${b.label}`, position: 'insideTopLeft', fill: 'var(--level-error)', fontSize: 11 } : undefined}
            />
          ))}
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_, payload) => {
                  const t = payload?.[0]?.payload?.t
                  if (typeof t !== 'number') return ''
                  const over = covering(result.bands, t, width)
                  return (
                    <div className="flex flex-col gap-0.5">
                      <span>{formatDateTime(t)}</span>
                      {over.map((b) => (
                        <span key={b.id} className="font-normal text-level-error" data-testid="tooltip-incident">
                          ● {b.label}
                        </span>
                      ))}
                      {over.length > 0 && onPickIncident && <span className="font-normal text-muted-foreground">Click to show its logs</span>}
                    </div>
                  )
                }}
              />
            }
          />
          {(['debug', 'info', 'warn', 'error'] as const).map((k) => (
            <Bar key={k} dataKey={k} stackId="lvl" fill={`var(--color-${k})`} isAnimationActive={intro} animationDuration={500} animationEasing="ease-out" onAnimationEnd={() => setIntro(false)} />
          ))}
        </BarChart>
      </ChartContainer>
    </Card>
  )
}
