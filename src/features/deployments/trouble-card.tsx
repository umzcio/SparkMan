import { CircleAlert } from 'lucide-react'
import { Bar, BarChart, XAxis, YAxis } from 'recharts'
import type { DeploymentHistory } from '@/api/types'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { formatDateTime, formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

const KINDS = [
  { key: 'failed', label: 'Failed', hint: 'the engine gave up on the request', color: 'var(--level-error)', text: 'text-level-error' },
  { key: 'refused', label: 'Refused', hint: 'turned away: too busy, too long or over a limit', color: 'var(--level-warn)', text: 'text-level-warn' },
  { key: 'clientLeft', label: 'Client left', hint: 'disconnected before the reply was done', color: 'var(--level-debug)', text: '' },
  { key: 'preempted', label: 'Preempted', hint: 'gave its place up to another request and went back to waiting', color: 'var(--level-debug)', text: '' },
] as const

/** Requests that didn't run straight through: a row per kind, its count over the range and when it happened. */
export function TroubleCard({ history, className }: { history: DeploymentHistory; className?: string }) {
  return (
    <Card className={cn('gap-3 py-4', className)} data-testid="trouble">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <CircleAlert className="size-4 text-muted-foreground" />
          Failures and interruptions
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-around gap-2 px-4">
        {KINDS.map((k) => {
          const total = history.totals[k.key]
          return (
            <div key={k.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 sm:grid-cols-[minmax(0,19rem)_3.5rem_minmax(0,1fr)]" data-testid={`trouble-${k.key}`}>
              <div className="min-w-0">
                <div className="text-sm font-medium">{k.label}</div>
                <div className="text-xs text-muted-foreground">{k.hint}</div>
              </div>
              <div className={cn('text-right font-mono text-sm tabular-nums', total ? k.text : 'text-muted-foreground')} title={total === null ? 'This engine doesn’t report it' : undefined}>
                {total === null ? '—' : formatNumber(total)}
              </div>
              {total ? (
                <ChartContainer config={{ [k.key]: { label: k.label, color: k.color } }} className="col-span-2 aspect-auto h-8 w-full border-b sm:col-span-1">
                  <BarChart data={history.points} margin={{ left: 0, right: 0, top: 2, bottom: 0 }} barCategoryGap={1}>
                    <XAxis dataKey="t" hide />
                    <YAxis hide domain={[0, 'auto']} />
                    <ChartTooltip
                      cursor={{ fill: 'var(--muted)' }}
                      content={
                        <ChartTooltipContent
                          labelFormatter={(_, payload) => {
                            const t: unknown = payload?.[0]?.payload?.t
                            return typeof t === 'number' ? formatDateTime(t) : ''
                          }}
                        />
                      }
                    />
                    <Bar dataKey={k.key} fill={`var(--color-${k.key})`} minPointSize={(v) => (v ? 3 : 0)} isAnimationActive={false} />
                  </BarChart>
                </ChartContainer>
              ) : (
                <div className="col-span-2 hidden h-px bg-border sm:col-span-1 sm:block" aria-hidden />
              )}
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}
