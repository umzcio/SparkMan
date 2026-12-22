import { Ban, CheckCircle2, CircleDashed, CircleSlash, ExternalLink, Loader2, Play, RotateCcw, Server, TriangleAlert, XCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useCancelSuite, useResumeSuite, useStartSuite, useSuites, useSuiteTargets } from '@/api/hooks'
import type { SuiteRun, SuiteStage, SuiteStageId, SuiteTarget } from '@/api/types'
import { EmptyState } from '@/components/query-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { rankBuilds, useBoard, type Build } from './data'
import { stageLeft, suiteEta } from './suite-eta'

const OPTIONAL: { id: SuiteStageId; label: string; hint: string }[] = [
  { id: 'speed', label: 'Speed suite', hint: 'decode 1/2/4 streams × T 0/0.7 × prose/code/count and prose at T 1, cold prefill 2K/8K/32K' },
  { id: 'gates', label: 'Gates', hint: 'exact, reuse, needle at the window; a failed gate stops the ZR Eval Suite' },
  { id: 'quality', label: 'Quick quality', hint: 'the sparkDash suite, 8 categories' },
  { id: 'tool-eval', label: 'Tool eval', hint: 'tool-eval-bench, every scenario' },
  { id: 'load', label: 'Load (AIPerf)', hint: 'highest concurrency held, with power' },
  { id: 'tier2', label: 'ZR Eval Suite', hint: 'the 8 tests, spread over the replicas' },
]

const localDay = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const slug = (s: string) => s.toLowerCase().replace(/×/g, 'x').replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)

/** The latest build of the same base model with all 8 Tier 2 tests: what a new run pairs with by default. */
export function defaultReference(builds: Build[], baseModel: string, except?: string): string | null {
  const ranked = rankBuilds(builds.filter((b) => b.baseModel === baseModel && b.id !== except && b.tier2.categories.overall), 'overall')
  return [...ranked].sort((a, b) => (b.build.ran.t2Last ?? '').localeCompare(a.build.ran.t2Last ?? ''))[0]?.build.id ?? null
}

export function RunSuiteView({ buildId, runId, onRun, onOpenBuild }: { buildId?: string; runId?: string; onRun: (id: string | undefined) => void; onOpenBuild: (id: string) => void }) {
  const runs = useSuites()
  const shown = (runId && runs.data?.find((r) => r.id === runId)) || runs.data?.find((r) => r.status === 'running') || runs.data?.[0]
  return (
    <div className="grid items-start gap-4 md:gap-6 xl:grid-cols-[minmax(320px,440px)_minmax(0,1fr)]" data-testid="run-panel">
      <StartForm buildId={buildId} onStarted={(r) => onRun(r.id)} />
      <div className="flex min-w-0 flex-col gap-4 md:gap-6">
        {runs.isPending ? (
          <Skeleton className="h-64 w-full" />
        ) : !shown ? (
          <EmptyState title="No full-suite run yet" description="Pick a launcher with a library model and start one; its stages show here as they run." />
        ) : (
          <RunLive run={shown} onOpenBuild={onOpenBuild} />
        )}
        {runs.data && runs.data.length > 1 && <RunList runs={runs.data} current={shown?.id} onPick={onRun} />}
      </div>
    </div>
  )
}

function StartForm({ buildId, onStarted }: { buildId?: string; onStarted: (r: SuiteRun) => void }) {
  const board = useBoard()
  const targets = useSuiteTargets()
  const start = useStartSuite()
  const list = targets.data ?? []
  const [launcherId, setLauncherId] = useState<string>('')
  const target = list.find((t) => t.launcherId === launcherId) ?? list.find((t) => !t.problem) ?? null
  const existing = buildId ? board.buildById(buildId) : null
  const [mode, setMode] = useState<'existing' | 'new'>(existing ? 'existing' : 'new')
  const [existingId, setExistingId] = useState(existing?.id ?? board.builds[0]?.id ?? '')
  const [name, setName] = useState('')
  const [baseModel, setBaseModel] = useState('')
  const [quant, setQuant] = useState('')
  const [origin, setOrigin] = useState<'ours' | 'community'>('ours')
  const picked = mode === 'existing' ? board.buildById(existingId) : null
  const base = picked?.baseModel ?? baseModel
  const [referenceId, setReferenceId] = useState<string | null | undefined>(undefined)
  const [stages, setStages] = useState<SuiteStageId[]>(OPTIONAL.map((s) => s.id))
  const [quick, setQuick] = useState(false)
  const [noDraft, setNoDraft] = useState('')

  useEffect(() => {
    if (!launcherId && target) setLauncherId(target.launcherId)
  }, [launcherId, target])
  // a new build defaults its name to the launcher's
  const newName = name || target?.name || ''
  const newId = slug(newName)
  const self = picked?.id ?? newId
  const ref = referenceId === undefined ? defaultReference(board.builds, base, self) : referenceId === self ? null : referenceId
  const problem = !target
    ? 'No launcher has a library model yet. Set one in a launcher (Deployments › Launchers) to run the suite on it.'
    : target.problem ?? (mode === 'new' && (!newId || !(baseModel || newName)) ? 'Name the build' : mode === 'new' && board.buildById(newId) ? `${newId} is on the leaderboard already: pick it under "Add to a build"` : null)

  const submit = () => {
    if (!target || problem) return
    const b = picked
      ? { id: picked.id, name: picked.name, baseModel: picked.baseModel, origin: picked.origin, quant: picked.quant, engine: picked.engine, sparks: target.nodeIds.length, org: picked.org ?? null }
      : { id: newId, name: newName, baseModel: baseModel || newName, origin, quant: quant || '—', engine: '', sparks: target.nodeIds.length }
    start.mutate(
      { launcherId: target.launcherId, build: b, options: { stages, tier2Quick: quick, noDraftField: noDraft.trim() || null, referenceId: ref } },
      { onSuccess: onStarted },
    )
  }

  return (
    <Card data-testid="run-form">
      <CardHeader>
        <CardTitle className="text-sm">Run full suite on a build</CardTitle>
        <CardDescription>
          The launcher's library model is copied and checked on its nodes, every idle replica is started, the suite runs, and what the run started is stopped. Results join the build's history and the
          leaderboard as each part finishes.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <Label className="text-muted-foreground">Launcher</Label>
          {targets.isPending ? (
            <Skeleton className="h-9 w-full" />
          ) : (
            <Select value={target?.launcherId ?? ''} onValueChange={setLauncherId} disabled={!list.length}>
              <SelectTrigger className="w-full" aria-label="Launcher" data-testid="run-launcher">
                <SelectValue placeholder="No launcher with a library model" />
              </SelectTrigger>
              <SelectContent>
                {list.map((t) => (
                  <SelectItem key={t.launcherId} value={t.launcherId}>
                    <span className={cn(t.problem && 'text-muted-foreground')}>{t.name}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {target && <Replicas target={target} />}
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <Label className="text-muted-foreground">Build on the leaderboard</Label>
            <div className="flex gap-1 text-xs">
              {(['new', 'existing'] as const).map((m) => (
                <button key={m} type="button" onClick={() => setMode(m)} className={cn('rounded px-2 py-0.5', mode === m ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                  {m === 'new' ? 'New build' : 'Add to a build'}
                </button>
              ))}
            </div>
          </div>
          {mode === 'existing' ? (
            <Select value={existingId} onValueChange={setExistingId}>
              <SelectTrigger className="w-full" aria-label="Build">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {board.families.map((f) => (
                  <SelectGroup key={f}>
                    <SelectLabel>{f}</SelectLabel>
                    {board.builds.filter((b) => b.baseModel === f).map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <Input className="col-span-2" value={name} placeholder={target?.name ?? 'Build name'} onChange={(e) => setName(e.target.value)} aria-label="Build name" />
              <Input value={baseModel} placeholder="Base model" onChange={(e) => setBaseModel(e.target.value)} aria-label="Base model" />
              <Input value={quant} placeholder="Quantization" onChange={(e) => setQuant(e.target.value)} aria-label="Quantization" />
              <div className="col-span-2 flex items-center justify-between text-xs text-muted-foreground">
                <span className="font-mono">id {newId || '—'}</span>
                <span className="flex gap-1">
                  {(['ours', 'community'] as const).map((o) => (
                    <button key={o} type="button" onClick={() => setOrigin(o)} className={cn('rounded px-2 py-0.5 capitalize', origin === o ? 'bg-muted text-foreground' : 'hover:text-foreground')}>
                      {o}
                    </button>
                  ))}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <Label className="text-muted-foreground">Pair the ZR Eval Suite with</Label>
          <Select value={ref ?? '__none'} onValueChange={(v) => setReferenceId(v === '__none' ? null : v)}>
            <SelectTrigger className="w-full" aria-label="Reference build">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none">No reference (no paired test)</SelectItem>
              {board.builds.filter((b) => b.tier2.categories.overall && b.id !== self).map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">An exact sign test over the items both builds answered, per test; a lead is marked at p &lt; 0.006.</p>
        </div>

        <div className="flex flex-col gap-2">
          <Label className="text-muted-foreground">Stages</Label>
          <div className="grid gap-1.5">
            {OPTIONAL.map((s) => (
              <label key={s.id} className="flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                <Checkbox className="mt-0.5" checked={stages.includes(s.id)} onCheckedChange={(on) => setStages((cur) => (on ? [...cur, s.id] : cur.filter((x) => x !== s.id)))} />
                <span className="flex flex-col">
                  {s.label}
                  <span className="text-xs text-muted-foreground">{s.hint}</span>
                </span>
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={quick} onCheckedChange={(on) => setQuick(on === true)} />
            ZR Eval Suite quick check (5 items per test, not on the leaderboard)
          </label>
          <div className="flex items-center gap-2">
            <Input value={noDraft} onChange={(e) => setNoDraft(e.target.value)} placeholder="draft" className="h-8 w-24 font-mono text-xs" aria-label="No-draft request field" />
            <span className="text-xs text-muted-foreground">request field that turns drafting off, for the exact gate (empty: drafting not checked)</span>
          </div>
        </div>
      </CardContent>
      <CardFooter className="flex flex-col items-stretch gap-2">
        <Button onClick={submit} disabled={!!problem || start.isPending} data-testid="run-start">
          {start.isPending ? <Loader2 className="animate-spin" /> : <Play />}
          Run full suite
        </Button>
        {problem && <p className="text-xs text-muted-foreground" data-testid="run-problem">{problem}</p>}
      </CardFooter>
    </Card>
  )
}

function Replicas({ target }: { target: SuiteTarget }) {
  return (
    <ul className="flex flex-col gap-1 text-xs" data-testid="run-replicas">
      {target.replicas.map((r, i) => (
        <li key={r.launcherId} className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2 py-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <Server className="size-3 shrink-0 text-muted-foreground" />
            <span className="truncate">{r.name}</span>
            {i === 0 && <Badge variant="outline" className="h-4 px-1 text-[10px]">first</Badge>}
          </span>
          <span className={cn('shrink-0 font-mono', r.idle ? 'text-brand' : 'text-muted-foreground')}>{r.nodeIds.join(' + ')} · {r.idle ? 'idle' : r.state}</span>
        </li>
      ))}
      <li className="text-muted-foreground">
        {target.replicas.filter((r) => r.idle).length} of {target.replicas.length} replica{target.replicas.length > 1 ? 's' : ''} idle. Replicas are launchers with the same library model, script and folder.
      </li>
    </ul>
  )
}

const STAGE_ICON: Record<SuiteStage['status'], typeof CheckCircle2> = { pending: CircleDashed, running: Loader2, done: CheckCircle2, failed: XCircle, skipped: CircleSlash }
const STAGE_TONE: Record<SuiteStage['status'], string> = { pending: 'text-muted-foreground', running: 'text-level-info', done: 'text-brand', failed: 'text-level-error', skipped: 'text-muted-foreground' }

function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

function RunLive({ run, onOpenBuild }: { run: SuiteRun; onOpenBuild: (id: string) => void }) {
  const now = useNow(run.status === 'running')
  const cancel = useCancelSuite()
  const resume = useResumeSuite()
  const eta = suiteEta(run, now)
  const board = useBoard()
  const onBoard = board.buildById(run.build.id)
  const tone = run.status === 'done' ? (run.error ? 'text-level-warn' : 'text-brand') : run.status === 'running' ? 'text-level-info' : run.status === 'cancelled' ? 'text-muted-foreground' : 'text-level-error'
  return (
    <Card className="gap-3 py-4" data-testid="run-live">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 px-4">
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex flex-wrap items-center gap-2 text-sm font-medium">
            {run.build.name}
            <span className={cn('text-xs font-normal capitalize', tone)} data-testid="run-status">{run.status}</span>
          </CardTitle>
          <CardDescription className="text-xs">
            Started {localDay(run.startedAt)} {new Date(run.startedAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })} ·{' '}
            {run.status === 'running' ? `running ${formatDuration(now - run.startedAt)}` : run.finishedAt ? `took ${formatDuration(run.finishedAt - run.startedAt)}` : ''}
            {eta && ` · ends about ${new Date(eta).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })} (from past runs)`}
          </CardDescription>
          {run.error && (
            <p className="flex items-start gap-1.5 text-xs text-level-warn">
              <TriangleAlert className="mt-0.5 size-3 shrink-0" />
              {run.error}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {onBoard && (
            <Button variant="outline" size="sm" onClick={() => onOpenBuild(run.build.id)}>
              <ExternalLink />
              Build page
            </Button>
          )}
          {run.status === 'running' ? (
            <Button variant="outline" size="sm" onClick={() => cancel.mutate(run.id)} disabled={cancel.isPending} data-testid="run-cancel">
              <Ban />
              Stop
            </Button>
          ) : run.status !== 'done' ? (
            <Button variant="outline" size="sm" onClick={() => resume.mutate(run.id)} disabled={resume.isPending}>
              <RotateCcw />
              Resume
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-1 px-4">
        {run.stages.map((s) => {
          const Icon = STAGE_ICON[s.status]
          const left = stageLeft(s, now)
          return (
            <div key={s.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 border-b py-2 last:border-b-0" data-testid={`stage-${s.id}`} data-status={s.status}>
              <Icon className={cn('mt-0.5 size-4', STAGE_TONE[s.status], s.status === 'running' && 'animate-spin')} />
              <div className="min-w-0">
                <div className="text-sm">{s.label}</div>
                {s.detail && <div className="text-xs break-words text-muted-foreground">{s.detail}</div>}
                {s.status === 'running' && <Progress value={Math.round(s.progress * 100)} className="mt-1.5 h-1.5" />}
              </div>
              <div className="text-right text-[11px] leading-tight text-muted-foreground">
                {s.hosts.length > 0 && <div className="font-mono">{s.hosts.join(' ')}</div>}
                <div>
                  {s.status === 'done' || s.status === 'failed'
                    ? s.startedAt && s.finishedAt
                      ? formatDuration(s.finishedAt - s.startedAt)
                      : ''
                    : s.status === 'running'
                      ? `~${formatDuration(left)} left`
                      : s.status === 'pending' && s.estimateMs
                        ? `~${formatDuration(s.estimateMs)}`
                        : ''}
                </div>
                {s.resultIds.length > 0 && <div>{s.resultIds.length} result{s.resultIds.length > 1 ? 's' : ''}</div>}
              </div>
            </div>
          )
        })}
      </CardContent>
      <div className="flex flex-col gap-1 border-t px-4 pt-3 text-xs">
        <span className="text-muted-foreground">Replicas</span>
        {run.replicas.map((r) => (
          <div key={r.launcherId} className="flex flex-wrap items-center justify-between gap-2">
            <span>{r.name}</span>
            <span className="font-mono text-muted-foreground">
              {r.nodeIds.join(' + ')} · {r.state}
              {r.hash && ` · ${r.hash}`}
            </span>
            {r.detail && <span className="w-full text-muted-foreground">{r.detail}</span>}
          </div>
        ))}
        {run.jobId && <span className="text-muted-foreground">Also on the Jobs page as {run.jobId}.</span>}
      </div>
    </Card>
  )
}

function RunList({ runs, current, onPick }: { runs: SuiteRun[]; current?: string; onPick: (id: string) => void }) {
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b px-4 py-3">
        <CardTitle className="text-sm font-medium">Earlier runs</CardTitle>
      </CardHeader>
      <ul className="divide-y">
        {runs.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => onPick(r.id)} className={cn('flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm hover:bg-muted/50', r.id === current && 'bg-muted/40')}>
              <span className="min-w-0 truncate">{r.build.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {localDay(r.startedAt)} · <span className="capitalize">{r.status}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  )
}
