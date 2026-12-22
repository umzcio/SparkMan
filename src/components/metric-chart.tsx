import type { LucideIcon } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { Area, AreaChart, CartesianGrid, XAxis, YAxis, type DotItemDotProps } from 'recharts'
import type { TimeRange } from '@/api/types'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { formatDateTime, formatTimeTick } from '@/lib/format'
import { cn } from '@/lib/utils'

export type MetricLike = { t: number } & Record<string, number | null>
/**
 * A line. Where the rows also carry `<key>Lo` and `<key>Hi` (the lowest and highest reading behind an averaged point)
 * the chart shades that band behind the line, so a short peak shows; a stacked chart has no bands.
 */
export interface Series {
  key: string
  label: string
  color: string
}

const band = (p: MetricLike, key: string): [number | null, number | null] => [p[`${key}Lo`] ?? null, p[`${key}Hi`] ?? null]

const alone = (data: MetricLike[], key: string, i = -1) => data[i]?.[key] != null && data[i - 1]?.[key] == null && data[i + 1]?.[key] == null

export function MetricChart({
  title, icon: Icon, data, series, format, range, domain, stacked = false, current, height = 160, emptyText = 'No data — node unreachable', className, style,
}: {
  title: string
  icon?: LucideIcon
  data: MetricLike[]
  series: Series[]
  format: (v: number) => string
  range: TimeRange
  domain?: [number, number | 'auto']
  stacked?: boolean
  current?: ReactNode
  height?: number
  emptyText?: string
  className?: string
  style?: CSSProperties
}) {
  const reduce = useReducedMotion()
  // draw in once on mount; live updates afterwards don't animate (a sliding window would wobble)
  const [intro, setIntro] = useState(!reduce)
  const config: ChartConfig = Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }]))
  const hasData = data.some((p) => series.some((s) => p[s.key] != null))
  const banded = stacked ? [] : series.filter((s) => data.some((p) => p[`${s.key}Hi`] != null))
  const anim = { isAnimationActive: intro, animationDuration: 700, animationEasing: 'ease-out' as const }
  return (
    <Card className={cn('gap-3 py-4', className)} style={style} data-testid={`chart-${title}`}>
      <CardHeader className="flex flex-row items-center justify-between px-4">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          {Icon && <Icon className="size-4 text-muted-foreground" />}
          {title}
        </CardTitle>
        {current !== undefined && <span className="font-mono text-sm tabular-nums">{current}</span>}
      </CardHeader>
      <CardContent className="px-2">
        {hasData ? (
          <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
            <AreaChart data={data} margin={{ left: 4, right: 8, top: 4, bottom: 0 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(t: number) => formatTimeTick(t, range)} tickLine={false} axisLine={false} minTickGap={40} fontSize={11} />
              <YAxis width={80} tickFormatter={(v: number) => format(v)} tickLine={false} axisLine={false} domain={domain ?? [0, 'auto']} fontSize={11} />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={(_, payload) => {
                      const t = payload?.[0]?.payload?.t
                      return typeof t === 'number' ? formatDateTime(t) : ''
                    }}
                    formatter={(value, name, item) => {
                      const [lo, hi] = band(item.payload as MetricLike, String(name))
                      return (
                        <div className="flex w-full items-center justify-between gap-4">
                          <span className="flex items-center gap-1.5 text-muted-foreground">
                            <span className="size-2 rounded-[2px]" style={{ background: `var(--color-${String(name)})` }} />
                            {config[String(name)]?.label ?? String(name)}
                          </span>
                          <span className="text-right font-mono tabular-nums">
                            {format(Number(value))}
                            {lo !== null && hi !== null && format(lo) !== format(hi) && (
                              <span className="block text-[11px] text-muted-foreground">
                                {format(lo)} – {format(hi)}
                              </span>
                            )}
                          </span>
                        </div>
                      )
                    }}
                  />
                }
              />
              {banded.map((s) => (
                <Area
                  key={`${s.key}-band`}
                  dataKey={(p: MetricLike) => {
                    const [lo, hi] = band(p, s.key)
                    return lo === null || hi === null ? null : [lo, hi]
                  }}
                  type="monotone"
                  stroke="none"
                  fill={`var(--color-${s.key})`}
                  fillOpacity={0.18}
                  {...anim}
                  connectNulls={false}
                  dot={false}
                  activeDot={false}
                  tooltipType="none"
                />
              ))}
              {series.map((s) => (
                <Area
                  key={s.key}
                  dataKey={s.key}
                  type="monotone"
                  stroke={`var(--color-${s.key})`}
                  fill={`var(--color-${s.key})`}
                  // with a band behind it the line stands alone: a wash down to zero would read as part of the band
                  fillOpacity={banded.includes(s) ? 0 : 0.12}
                  strokeWidth={1.5}
                  stackId={stacked ? 'stack' : undefined}
                  {...anim}
                  onAnimationEnd={() => setIntro(false)}
                  connectNulls={false}
                  // a line can't show a point with nothing on either side of it
                  dot={({ key, cx, cy, index }: DotItemDotProps) =>
                    alone(data, s.key, index) && cx != null && cy != null ? <circle key={key} cx={cx} cy={cy} r={2} fill={`var(--color-${s.key})`} /> : <g key={key} />
                  }
                />
              ))}
            </AreaChart>
          </ChartContainer>
        ) : (
          <div className="grid place-items-center text-sm text-muted-foreground" style={{ height }} data-testid="chart-empty">
            {emptyText}
          </div>
        )}
        {series.length > 1 && (
          <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {series.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <span className="size-2 rounded-full" style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
