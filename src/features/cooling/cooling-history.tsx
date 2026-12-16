import { useState } from 'react'
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { useCoolingSeries } from '@/api/hooks'
import type { CoolingPoint, Fan, RackFan, TimeRange } from '@/api/types'
import { TimeRangeToggle } from '@/components/time-range-toggle'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDateTime, formatTimeTick } from '@/lib/format'
import { formatInUnit, toUnit } from '@/lib/temp'
import { useTempUnit } from '@/lib/use-temp-unit'
import { FAN_COLORS, RACK_AIR_COLOR, RACK_COLOR } from './fan-colors'


/** the same choices as node metrics; history is kept 1 day at 2 s, then 30 days of minutes */
export const COOLING_RANGES: TimeRange[] = ['15m', '1h', '6h', '24h', '7d']

export function CoolingHistory({ fans, rack }: { fans: Fan[]; rack?: RackFan }) {
  const [range, setRange] = useState<TimeRange>('15m')
  const series = useCoolingSeries(range)
  const [unit] = useTempUnit()
  // temperatures are charted in the chosen unit, so the axis ticks land on its round numbers
  const inUnit = (c: number | null | undefined) => (c == null ? null : toUnit(c, unit))
  const tempFloor = Math.floor(toUnit(30, unit) / 5) * 5
  const config: ChartConfig = Object.fromEntries([
    ...fans.map((f, i) => [`duty_${f.id}`, { label: f.name, color: FAN_COLORS[i % FAN_COLORS.length] }]),
    // the rack fan and rack air: their own lines, apart from the zone fans
    ...(rack?.supported ? [['rackDuty', { label: 'Rack fan', color: RACK_COLOR }]] : []),
    ['hottest', { label: 'Hottest box', color: 'var(--level-warn)' }],
    ...(rack?.probeSeen ? [['rackAir', { label: 'Rack air', color: RACK_AIR_COLOR }]] : []),
  ])
  const isTemp = (name: string) => name === 'hottest' || name === 'rackAir'
  /** the hottest box over all zones, and which box it was */
  const hottest = (p: CoolingPoint) => {
    let best: { temp: number; node: string | null } | null = null
    for (const f of fans) {
      const t = p.zoneTempC[f.id]
      if (t != null && (!best || t > best.temp)) best = { temp: t, node: p.zoneNode?.[f.id] ?? null }
    }
    return best
  }
  const data = (series.data ?? []).map((p) => ({
    t: p.t,
    ...Object.fromEntries(fans.map((f) => [`duty_${f.id}`, p.duty[f.id] ?? null])),
    hottest: inUnit(hottest(p)?.temp),
    hottestNode: hottest(p)?.node ?? null,
    rackDuty: p.rack?.duty ?? null,
    rackAir: inUnit(p.rack?.tempC),
  }))
  return (
    <Card className="gap-3 py-4" data-testid="cooling-history">
      <CardHeader className="flex flex-row items-center justify-between px-4">
        <CardTitle className="text-sm font-medium">Fan speed and temperatures</CardTitle>
        <TimeRangeToggle value={range} onChange={setRange} ranges={COOLING_RANGES} />
      </CardHeader>
      <CardContent className="px-2">
        {series.data ? (
          <ChartContainer config={config} className="aspect-auto h-64 w-full">
            <LineChart data={data} margin={{ left: 4, right: 8, top: 4, bottom: 0 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(t: number) => formatTimeTick(t, range)} tickLine={false} axisLine={false} minTickGap={40} fontSize={11} />
              <YAxis yAxisId="duty" domain={[0, 100]} tickFormatter={(v: number) => `${v}%`} tickLine={false} axisLine={false} width={40} fontSize={11} />
              <YAxis yAxisId="temp" orientation="right" domain={[(min: number) => Math.min(tempFloor, Math.floor(min / 5) * 5), 'auto']} allowDecimals={false} tickFormatter={(v: number) => formatInUnit(v, unit)} tickLine={false} axisLine={false} width={unit === 'F' ? 56 : 48} fontSize={11} />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={(_, p) => (p?.[0]?.payload?.t ? formatDateTime(p[0].payload.t) : '')}
                    formatter={(value, name, item) => (
                      <div className="flex w-full items-center gap-2">
                        <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: item.color }} aria-hidden />
                        <span className="text-muted-foreground">{config[String(name)]?.label}{name === 'hottest' && item.payload?.hottestNode ? ` · ${item.payload.hottestNode}` : ''}</span>
                        <span className="ml-auto pl-3 font-mono font-medium tabular-nums">{isTemp(String(name)) ? formatInUnit(Number(value), unit, { digits: name === 'rackAir' ? 1 : 0 }) : `${Math.round(Number(value))}%`}</span>
                      </div>
                    )}
                  />
                }
              />
              {fans.map((f) => (
                <Line key={f.id} yAxisId="duty" dataKey={`duty_${f.id}`} type="stepAfter" stroke={`var(--color-duty_${f.id})`} strokeWidth={2} dot={false} isAnimationActive={false} />
              ))}
              {rack?.supported && <Line yAxisId="duty" dataKey="rackDuty" type="stepAfter" stroke="var(--color-rackDuty)" strokeWidth={2} dot={false} isAnimationActive={false} />}
              <Line yAxisId="temp" dataKey="hottest" type="monotone" stroke="var(--color-hottest)" strokeDasharray="4 3" strokeWidth={1.5} dot={false} isAnimationActive={false} />
              {rack?.probeSeen && <Line yAxisId="temp" dataKey="rackAir" type="monotone" stroke="var(--color-rackAir)" strokeDasharray="1 3" strokeWidth={1.5} dot={false} isAnimationActive={false} />}
              <ChartLegend content={<ChartLegendContent />} />
            </LineChart>
          </ChartContainer>
        ) : (
          <Skeleton className="h-64 w-full" />
        )}
      </CardContent>
    </Card>
  )
}
