import { useQueryClient } from '@tanstack/react-query'
import { Play, Square } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useClient } from '@/api/client'
import { qk, useCancelShowcase, useDeployments, useShowcases, useStartShowcase } from '@/api/hooks'
import type { ShowcaseRoute, ShowcaseSession } from '@/api/types'
import { PageBody, PageHeader } from '@/components/page-header'
import { EmptyState } from '@/components/query-state'
import { StatTile } from '@/components/stat-tile'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { formatDateTime, formatDuration } from '@/lib/format'
import { applyShowcaseDelta } from '@/lib/showcase'
import { cn } from '@/lib/utils'
import { customPrompts, pickPrompts, PROMPT_SETS, type PromptSet } from './prompts'
import { TerminalCard } from './terminal-card'

const COUNTS = [1, 2, 4, 8, 12, 16, 24, 32]
const MAX_TOKENS = [256, 512, 1024, 2048, 4096]

/** Follows one run: the whole session first, then deltas; finished runs arrive whole and end at once. */
function useShowcaseSession(id: string | null): ShowcaseSession | null {
  const client = useClient()
  const qc = useQueryClient()
  const [session, setSession] = useState<ShowcaseSession | null>(null)
  useEffect(() => {
    setSession(null)
    if (!id) return
    return client.streamShowcase(id, {
      onState: setSession,
      onDelta: (d) => setSession((s) => (s ? applyShowcaseDelta(s, d) : s)),
      onEnd: (s) => {
        setSession(s)
        void qc.invalidateQueries({ queryKey: qk.showcases })
      },
    })
  }, [client, qc, id])
  return session
}

/** All-streams tok/s over the run, as a small line. */
function Sparkline({ values }: { values: number[] }) {
  const pts = values.slice(-240)
  if (pts.length < 2) return <div className="h-8" />
  const max = Math.max(1, ...pts)
  const d = pts.map((v, i) => `${((i / (pts.length - 1)) * 100).toFixed(2)},${(30 - (v / max) * 28).toFixed(2)}`).join(' ')
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-8 w-full" aria-hidden>
      <polyline points={`0,30 ${d} 100,30`} className="fill-brand/15 stroke-none" />
      <polyline points={d} className="fill-none stroke-brand" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

function Field({ label, htmlFor, children, className }: { label: string; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  )
}

export function ShowcasePage({ nav }: { nav: ReactNode }) {
  const deployments = useDeployments()
  const runs = useShowcases()
  const start = useStartShowcase()
  const cancel = useCancelShowcase()
  const [now, setNow] = useState(() => Date.now())

  const serving = (deployments.data ?? []).filter((d) => d.status === 'serving' || d.status === 'degraded')
  const [deploymentId, setDeploymentId] = useState<string | null>(null)
  const dep = serving.find((d) => d.id === deploymentId) ?? serving[0] ?? null
  const [route, setRoute] = useState<ShowcaseRoute>('engine')
  const [set, setSet] = useState<PromptSet>('mixed')
  const [count, setCount] = useState(8)
  const [custom, setCustom] = useState('')
  const [maxTokens, setMaxTokens] = useState(512)
  const [temperature, setTemperature] = useState('0.7')
  const [thinking, setThinking] = useState(false)
  const [fill, setFill] = useState(true)

  const list = runs.data ?? []
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const shownId = selectedId ?? list.find((r) => r.status === 'running')?.id ?? list[0]?.id ?? null
  const session = useShowcaseSession(shownId)
  const running = session?.status === 'running'

  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [running])

  const prompts = set === 'custom' ? customPrompts(custom) : pickPrompts(set, count)
  const temp = Number(temperature)
  const problem = !dep
    ? 'No model is serving'
    : prompts.length === 0
      ? 'Write at least one prompt'
      : prompts.length > 32
        ? 'At most 32 prompts'
        : prompts.some((p) => p.length > 4000)
          ? 'A prompt is longer than 4,000 characters'
          : temperature.trim() === '' || !Number.isFinite(temp) || temp < 0 || temp > 2
            ? 'Temperature must be 0 to 2'
            : null
  const busyHere = list.some((r) => r.status === 'running' && r.deploymentId === dep?.id)

  const go = () => {
    if (!dep || problem) return
    start.mutate({ deploymentId: dep.id, route, prompts, maxTokens, temperature: temp, thinking, fill }, { onSuccess: (s) => setSelectedId(s.id) })
  }

  const ttft = median((session?.streams ?? []).flatMap((s) => (s.ttftMs === null ? [] : [s.ttftMs])))
  const finished = session?.streams.filter((s) => s.status !== 'pending' && s.status !== 'streaming').length ?? 0
  const elapsed = session ? (session.endedAt ?? now) - session.startedAt : 0
  const overall = session && session.endedAt && elapsed > 0 ? (session.totalTokens / elapsed) * 1000 : null
  const streams = useMemo(() => session?.streams ?? [], [session])

  return (
    <>
      <PageHeader fleetData="benchmarks" crumbs={[{ label: 'AI Gateway', to: '/gateway' }, { label: 'Benchmarks' }]} title="Benchmarks" description="Showcase: stream many prompts into one model at once and watch them decode." actions={nav} />
      <PageBody>
        <Card className="gap-4">
          <CardHeader>
            <CardTitle className="text-sm">Showcase</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Model" htmlFor="sc-model" className="sm:col-span-2">
              <Select value={dep?.id ?? ''} onValueChange={setDeploymentId} disabled={serving.length === 0}>
                <SelectTrigger id="sc-model" className="w-full min-w-0 overflow-hidden" data-testid="showcase-model">
                  <SelectValue placeholder={deployments.isPending ? 'Loading…' : 'No model is serving'} />
                </SelectTrigger>
                <SelectContent>
                  {serving.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      <span className="font-mono">{d.displayName || d.model}</span>
                      <span className="truncate text-muted-foreground">
                        {d.engine} · {d.replicas[0]?.nodeIds.join(' ')}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Send to">
              <ToggleGroup type="single" variant="outline" size="sm" value={route} onValueChange={(v) => v && setRoute(v as ShowcaseRoute)} aria-label="Send to" className="w-full">
                <ToggleGroupItem value="engine" className="flex-1 data-[state=on]:bg-accent data-[state=on]:text-brand">
                  Engine
                </ToggleGroupItem>
                <ToggleGroupItem value="gateway" className="flex-1 data-[state=on]:bg-accent data-[state=on]:text-brand">
                  Gateway
                </ToggleGroupItem>
              </ToggleGroup>
            </Field>
            <Field label="Streams" htmlFor="sc-count">
              <Select value={String(count)} onValueChange={(v) => setCount(Number(v))} disabled={set === 'custom'}>
                <SelectTrigger id="sc-count" className="w-full font-mono" data-testid="showcase-count">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {COUNTS.map((n) => (
                    <SelectItem key={n} value={String(n)} className="font-mono">
                      {n}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Prompts" className="sm:col-span-2">
              <ToggleGroup type="single" variant="outline" size="sm" value={set} onValueChange={(v) => v && setSet(v as PromptSet)} aria-label="Prompts" className="w-full flex-wrap">
                {PROMPT_SETS.map((p) => (
                  <ToggleGroupItem key={p.id} value={p.id} title={p.hint} className="flex-1 data-[state=on]:bg-accent data-[state=on]:text-brand">
                    {p.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
            <Field label="Max tokens per stream" htmlFor="sc-max">
              <Select value={String(maxTokens)} onValueChange={(v) => setMaxTokens(Number(v))}>
                <SelectTrigger id="sc-max" className="w-full font-mono">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MAX_TOKENS.map((n) => (
                    <SelectItem key={n} value={String(n)} className="font-mono">
                      {n.toLocaleString('en-US')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Temperature" htmlFor="sc-temp">
              <Input id="sc-temp" inputMode="decimal" value={temperature} onChange={(e) => setTemperature(e.target.value.replace(/[^\d.]/g, ''))} className="font-mono" aria-invalid={problem?.startsWith('Temperature') || undefined} />
            </Field>
            {set === 'custom' && (
              <Field label="Your prompts, one per line (up to 32)" htmlFor="sc-custom" className="sm:col-span-2 lg:col-span-4">
                <Textarea id="sc-custom" value={custom} onChange={(e) => setCustom(e.target.value)} rows={4} placeholder={'Explain how tides work.\nWrite a JSON list of 20 made-up cities.'} className="font-mono text-sm" />
              </Field>
            )}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 sm:col-span-2 lg:col-span-4">
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={thinking} onCheckedChange={setThinking} aria-label="Thinking" />
                Thinking
              </label>
              <label className="flex items-center gap-2 text-sm" title="Sends min_tokens and ignore_eos so every stream runs to the max; dropped if the engine refuses them">
                <Switch checked={fill} onCheckedChange={setFill} aria-label="Run to max tokens" />
                Run every stream to max tokens
              </label>
            </div>
          </CardContent>
          <CardFooter className="flex flex-wrap items-center gap-3">
            {running ? (
              <Button variant="outline" onClick={() => session && cancel.mutate(session.id)} disabled={cancel.isPending} data-testid="showcase-stop">
                <Square />
                Stop
              </Button>
            ) : (
              <Button onClick={go} disabled={problem !== null || start.isPending || busyHere} data-testid="showcase-start">
                <Play />
                Start {prompts.length > 0 && prompts.length <= 32 ? `${prompts.length} stream${prompts.length === 1 ? '' : 's'}` : ''}
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              {problem ??
                (route === 'engine'
                  ? 'Requests go straight to the engine. Anything else using this model slows down while it runs.'
                  : "Requests go through the gateway with SparkMan's benchmark key, so they show in Usage and can land on any copy of the model.")}
            </p>
          </CardFooter>
        </Card>

        {session ? (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <Badge variant={running ? 'default' : 'secondary'} data-testid="showcase-status">
                {session.status === 'running' ? 'running' : session.status === 'done' ? 'done' : session.status === 'cancelled' ? 'stopped' : 'failed'}
              </Badge>
              <span className="font-mono">{session.label}</span>
              <span className="text-muted-foreground">
                {session.route === 'engine' ? `engine on ${session.nodeIds.join(' ')}` : 'through the gateway'} · {session.streams.length} streams · {session.maxTokens.toLocaleString('en-US')} max tokens · T {session.temperature}
                {session.thinking ? ' · thinking' : ''}
                {session.fill ? ' · run to max' : ''} · {formatDateTime(session.startedAt)}
              </span>
              {session.error && <span className="text-level-error">{session.error}</span>}
              {list.length > 1 && (
                <Select value={session.id} onValueChange={setSelectedId}>
                  <SelectTrigger size="sm" className="ml-auto w-64" aria-label="Earlier runs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {list.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        <span>{formatDateTime(r.startedAt)}</span>
                        <span className="truncate text-muted-foreground">
                          {r.label} · {r.streams.length}× {r.status === 'running' ? '· running' : ''}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <StatTile
                label="All streams"
                className="col-span-2 lg:col-span-1"
                testId="showcase-rate"
                tone="brand"
                value={
                  <>
                    {(running ? session.tokPerSec : (overall ?? 0)).toFixed(1)}
                    <span className="ml-1 text-sm font-normal text-muted-foreground">tok/s</span>
                  </>
                }
                hint={
                  <>
                    <Sparkline values={session.rate} />
                    {running ? 'now, every stream together' : 'every token over the whole run'}
                  </>
                }
              />
              <StatTile label="Peak" value={session.peakTokPerSec.toFixed(1)} hint="tok/s over half a second" />
              <StatTile label="Tokens" value={session.totalTokens.toLocaleString('en-US')} hint={`${formatDuration(elapsed)} elapsed`} />
              <StatTile label="Streams done" value={`${finished} / ${session.streams.length}`} hint={`${session.streams.filter((s) => s.status === 'error').length} failed`} />
              <StatTile label="Median TTFT" value={ttft === null ? '—' : `${(ttft / 1000).toFixed(2)} s`} hint="time to first token" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" data-testid="showcase-grid">
              {streams.map((s, i) => (
                <TerminalCard key={i} stream={s} index={i} />
              ))}
            </div>
          </>
        ) : (
          !runs.isPending && <EmptyState title="No showcase yet" description="Pick a model and start a run; each prompt streams in its own card." />
        )}
      </PageBody>
    </>
  )
}
