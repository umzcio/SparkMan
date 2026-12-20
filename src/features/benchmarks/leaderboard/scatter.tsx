import { useState } from 'react'
import { CartesianGrid, ErrorBar, LabelList, Line, ComposedChart, Scatter, XAxis, YAxis, ZAxis } from 'recharts'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ChartContainer, ChartTooltip, type ChartConfig } from '@/components/ui/chart'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { type Build, type Tab, RANK_KEY, fmtSpeed, interval, useBoard } from './data'
import { OrgLogo } from './cells'

type XKey = 'decode1' | 'decode4'

interface Dot {
  id: string
  name: string
  base: string
  x: number
  y: number
  lo: number
  hi: number
  frontier: boolean
  color: string
  err: [number, number]
}

/** Builds no other build beats on both quality and speed. */
function frontier(dots: Omit<Dot, 'frontier' | 'err'>[]): Set<string> {
  return new Set(dots.filter((d) => !dots.some((o) => o !== d && o.x >= d.x && o.y >= d.y && (o.x > d.x || o.y > d.y))).map((d) => d.id))
}

export function QualitySpeedScatter({ builds, tab, onOpen }: { builds: Build[]; tab: Tab; onOpen: (id: string) => void }) {
  const board = useBoard()
  const { familyColor } = board
  const [xKey, setXKey] = useState<XKey>('decode1')
  const yKey = tab === 'speed' ? 'overall' : RANK_KEY[tab]
  const yLabel = { overall: 'ZR Eval overall', reasoning: 'Reasoning', livebench_coding: 'LiveBench coding', tools: 'Tool use' }[yKey as string] ?? 'ZR Eval overall'
  const raw = builds.flatMap((b) => {
    const iv = interval(b, yKey)
    const x = b.speed[xKey]?.value
    return iv && x ? [{ id: b.id, name: b.name, base: b.baseModel, x, y: iv.mean * 100, lo: iv.lo * 100, hi: iv.hi * 100, color: familyColor(b.baseModel) }] : []
  })
  const front = frontier(raw)
  const dots: Dot[] = raw.map((d) => ({ ...d, frontier: front.has(d.id), err: [d.y - d.lo, d.hi - d.y] as [number, number] }))
  const line = dots.filter((d) => d.frontier).sort((a, b) => a.x - b.x)
  const missing = builds.length - dots.length
  const families = board.families.filter((f) => dots.some((d) => d.base === f))
  const config: ChartConfig = { y: { label: yLabel, color: 'var(--brand)' } }

  return (
    <Card className="gap-3 py-4" data-testid="lb-scatter">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 px-4">
        <div>
          <CardTitle className="text-sm font-medium">
            {yLabel} vs decode speed
          </CardTitle>
          <CardDescription className="mt-1 text-xs">
            One dot per build with both numbers ({dots.length}; {missing} shown builds lack one). Ringed dots are on the frontier: no other build is both faster and better. Whiskers are the 95% interval.
          </CardDescription>
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" value={xKey} onValueChange={(v) => v && setXKey(v as XKey)} aria-label="Speed axis">
          <ToggleGroupItem value="decode1" className="px-3 font-mono text-xs data-[state=on]:text-brand">
            1 stream
          </ToggleGroupItem>
          <ToggleGroupItem value="decode4" className="px-3 font-mono text-xs data-[state=on]:text-brand">
            4 streams
          </ToggleGroupItem>
        </ToggleGroup>
      </CardHeader>
      <CardContent className="px-2">
        {dots.length === 0 ? (
          <p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">No shown build has both a {yLabel.toLowerCase()} score and a decode figure.</p>
        ) : (
          <ChartContainer config={config} className="aspect-auto h-80 w-full">
            <ComposedChart margin={{ left: 4, right: 28, top: 20, bottom: 16 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis
                type="number"
                dataKey="x"
                scale="log"
                domain={[Math.min(...dots.map((d) => d.x)) / 1.2, Math.max(...dots.map((d) => d.x)) * 1.2]}
                allowDataOverflow
                tickFormatter={(v: number) => fmtSpeed('decode1', v)}
                tickLine={false}
                axisLine={false}
                fontSize={11}
                label={{ value: `Decode tok/s, ${xKey === 'decode1' ? '1 stream' : '4 streams'} (log)`, position: 'insideBottom', offset: -10, fontSize: 11, fill: 'var(--muted-foreground)' }}
              />
              <YAxis
                type="number"
                dataKey="y"
                domain={[Math.floor(Math.min(...dots.map((d) => d.lo)) - 1), Math.min(100, Math.ceil(Math.max(...dots.map((d) => d.hi)) + 1))]}
                tickFormatter={(v: number) => `${v.toFixed(0)}`}
                tickLine={false}
                axisLine={false}
                fontSize={11}
                width={40}
                label={{ value: `${yLabel} (%)`, angle: -90, position: 'insideLeft', fontSize: 11, fill: 'var(--muted-foreground)', dx: 6, dy: 40 }}
              />
              <ZAxis range={[70, 70]} />
              <ChartTooltip cursor={{ strokeDasharray: '3 3' }} content={<DotTooltip xKey={xKey} yLabel={yLabel} />} />
              <Line data={line} dataKey="y" type="stepAfter" stroke="var(--brand)" strokeOpacity={0.5} strokeDasharray="4 4" dot={false} isAnimationActive={false} legendType="none" tooltipType="none" />
              <Scatter data={dots} isAnimationActive={false} onClick={(d: unknown) => onOpen((d as { payload?: Dot }).payload?.id ?? (d as Dot).id)} shape={<DotShape />} className="cursor-pointer">
                <ErrorBar dataKey="err" direction="y" width={0} stroke="var(--muted-foreground)" strokeOpacity={0.45} strokeWidth={1.25} />
                <LabelList dataKey="name" content={<FrontierLabel dots={dots} />} />
              </Scatter>
            </ComposedChart>
          </ChartContainer>
        )}
        <div className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {families.map((f) => (
            <span key={f} className="flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ background: familyColor(f) }} />
              <OrgLogo org={board.builds.find((b) => b.baseModel === f)?.org} size="sm" />
              {f}
            </span>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}

function DotShape(props: { cx?: number; cy?: number; payload?: Dot }) {
  const { cx = 0, cy = 0, payload } = props
  if (!payload) return null
  return (
    <g>
      {payload.frontier && <circle cx={cx} cy={cy} r={8} fill="none" stroke="var(--brand)" strokeWidth={1.5} />}
      <circle cx={cx} cy={cy} r={4.5} fill={payload.color} stroke="var(--card)" strokeWidth={1.5} />
    </g>
  )
}

function FrontierLabel(props: { x?: number | string; y?: number | string; value?: string | number; index?: number; dots: Dot[]; viewBox?: { x: number } }) {
  const d = props.index !== undefined ? props.dots[props.index] : undefined
  if (!d?.frontier) return null
  // the fastest frontier dot sits at the right edge: label it on its left
  const right = d.x === Math.max(...props.dots.map((o) => o.x))
  return (
    <text x={Number(props.x) + (right ? -11 : 11)} y={Number(props.y) - 9} textAnchor={right ? 'end' : 'start'} fontSize={10.5} fill="var(--foreground)" className="pointer-events-none">
      {d.name}
    </text>
  )
}

function DotTooltip({ active, payload, xKey, yLabel }: { active?: boolean; payload?: { payload: Dot }[]; xKey: XKey; yLabel: string }) {
  const d = payload?.[0]?.payload
  if (!active || !d || !('name' in d)) return null
  return (
    <div className="grid min-w-48 gap-1 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <div className="text-[11px] text-muted-foreground">{d.base}</div>
      <div className="font-medium">{d.name}</div>
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">{yLabel}</span>
        <span className="font-mono tabular-nums">
          {d.y.toFixed(1)} <span className="text-muted-foreground">({d.lo.toFixed(1)}–{d.hi.toFixed(1)})</span>
        </span>
      </div>
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">Decode, {xKey === 'decode1' ? '1 stream' : '4 streams'}</span>
        <span className="font-mono tabular-nums">{fmtSpeed(xKey, d.x)} tok/s</span>
      </div>
      {d.frontier && <div className="text-brand">On the frontier</div>}
      <div className="text-[11px] text-muted-foreground">Click to open the build</div>
    </div>
  )
}
