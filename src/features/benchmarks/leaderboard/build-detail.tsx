import { ArrowLeft, Award, Clock, Columns3, ExternalLink, FileText, Gauge, History, Layers, Play } from 'lucide-react'
import { StatTile } from '@/components/stat-tile'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { stagger } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { BuildChips, HostsDetail, MeasureHover, OrgLogo, ScoreHover, SPEED_TITLE } from './cells'
import { TESTS, type Build, type SpeedId, type TestScore, fmtDate, fmtRange, fmtSpeed, pct, rankBuilds, useBoard } from './data'

const NUM = 'text-right font-mono tabular-nums'

/** A 0-100 track with the 95% interval as a band and the mean as a tick. */
function CiBar({ lo, hi, mean }: { lo: number; hi: number; mean: number }) {
  return (
    <div className="relative h-2 w-full min-w-16 rounded-full bg-muted md:min-w-28" aria-hidden>
      <div className="absolute inset-y-0 rounded-full bg-brand/30" style={{ left: `${lo * 100}%`, width: `${Math.max(0.5, (hi - lo) * 100)}%` }} />
      <div className="absolute inset-y-[-2px] w-0.5 rounded-full bg-brand" style={{ left: `${mean * 100}%` }} />
    </div>
  )
}

export function BuildDetail({ build, onBack, onCompare, onRun }: { build: Build; onBack: () => void; onCompare: (ids: string[]) => void; onRun?: (id: string) => void }) {
  const { builds, shortHost, groupLabel } = useBoard()
  const overallRank = rankBuilds(builds, 'overall').find((r) => r.build.id === build.id)?.rank ?? null
  const o = build.tier2.categories.overall
  const siblings = builds.filter((b) => b.baseModel === build.baseModel && b.id !== build.id)
  const speedKeys = (['decode1', 'decode2', 'decode4', 'prefill8k', 'ttft'] as SpeedId[]).filter((k) => build.speed[k])
  const history = [...build.history].sort((a, b) => b.date.localeCompare(a.date))

  return (
    <div className="flex flex-col gap-4 md:gap-6" data-testid="build-detail">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <Button variant="ghost" size="sm" className="-ml-2 h-7 text-muted-foreground" onClick={onBack}>
            <ArrowLeft />
            Leaderboard
          </Button>
          <div className="flex items-center gap-3">
            <OrgLogo org={build.org} size="lg" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {build.baseModel}
                {build.org?.id && <span>· {build.org.name}</span>}
                {build.builderOrg && (
                  <span className="inline-flex items-center gap-1">
                    · built by <OrgLogo org={build.builderOrg} size="sm" /> {build.builderOrg.name}
                  </span>
                )}
              </div>
              <h2 className="text-xl font-semibold tracking-tight">{build.name}</h2>
            </div>
          </div>
          <BuildChips build={build} />
          <p className="max-w-3xl text-sm text-muted-foreground">{build.quantDetail}</p>
          <p className="max-w-3xl font-mono text-xs text-muted-foreground">
            {build.engine}
            {build.engineCommit && ` @ ${build.engineCommit}`}
            {build.engineDetail && ` · ${build.engineDetail}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => onCompare([build.id, ...siblings.slice(0, 1).map((s) => s.id)])} disabled={siblings.length === 0}>
            <Columns3 />
            Compare with {siblings[0]?.name ?? '…'}
          </Button>
          {onRun && (
            <Button size="sm" onClick={() => onRun(build.id)}>
              <Play />
              Run full suite
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile className="enter-fade-up" style={stagger(0)} label="ZR Eval overall" icon={Award} tone="brand" value={o ? `${pct(o.mean)}%` : '—'} hint={o ? `95% ${pct(o.lo)}–${pct(o.hi)} · rank ${overallRank} of ${builds.filter((b) => b.tier2.categories.overall).length}` : `${Object.keys(build.tier2.tests).length} of 8 tests measured; no overall`} />
        <StatTile className="enter-fade-up" style={stagger(1)} label="Decode, 1 stream" icon={Gauge} value={build.speed.decode1 ? `${fmtSpeed('decode1', build.speed.decode1.value)} tok/s` : '—'} hint={build.speed.decode4 ? `${fmtSpeed('decode4', build.speed.decode4.value)} tok/s at 4 streams` : 'no 4-stream figure'} />
        <StatTile className="enter-fade-up" style={stagger(2)} label="Prefill, 8K" icon={Clock} value={build.speed.prefill8k ? `${fmtSpeed('prefill8k', build.speed.prefill8k.value)} tok/s` : '—'} hint={build.speed.ttft ? `TTFT ${fmtSpeed('ttft', build.speed.ttft.value)}` : 'no TTFT figure'} />
        <StatTile className="enter-fade-up" style={stagger(3)} label="Footprint" icon={Layers} value={`${build.sparks} Spark${build.sparks > 1 ? 's' : ''}`} hint={[build.sizeGiB ? `${build.sizeGiB} GiB` : null, build.streams ? `${build.streams} streams` : null].filter(Boolean).join(' · ') || undefined} />
      </div>

      <RunTimeline build={build} />

      <div className="grid items-start gap-4 md:gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
        <div className="flex min-w-0 flex-col gap-4 md:gap-6">
          <Card className="gap-0 py-0" data-testid="scorecard">
            <CardHeader className="border-b px-4 py-3">
              <CardTitle className="text-sm font-medium">ZR Eval Suite scorecard</CardTitle>
            </CardHeader>
            <Table stack={false}>
              <TableHeader>
                <TableRow>
                  <TableHead>Test</TableHead>
                  <TableHead className="text-right">Score</TableHead>
                  <TableHead className="w-[30%]">95% interval</TableHead>
                  <TableHead className="text-right">Items</TableHead>
                  <TableHead className="hidden md:table-cell">Ran</TableHead>
                  <TableHead className="hidden md:table-cell">Sparks</TableHead>
                  <TableHead className="hidden lg:table-cell">Engine</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {TESTS.map((t) => {
                  const s = build.tier2.tests[t.id]
                  return (
                    <TableRow key={t.id}>
                      <TableCell className="whitespace-normal">
                        <div className="text-sm">{t.label}</div>
                        <div className="text-[11px] text-muted-foreground">{t.items}</div>
                      </TableCell>
                      {s ? (
                        <>
                          <TableCell className={NUM}>
                            <HoverCard openDelay={80} closeDelay={60}>
                              <HoverCardTrigger asChild>
                                <span tabIndex={0} className="cursor-default rounded px-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50">
                                  {pct(s.mean)}
                                  {s.flags && s.flags.length > 0 && <span className="ml-1 inline-block size-1.5 rounded-full bg-level-warn align-middle" />}
                                </span>
                              </HoverCardTrigger>
                              <HoverCardContent side="top" className="w-80">
                                <ScoreHover title={t.label} score={s} build={build} />
                              </HoverCardContent>
                            </HoverCard>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <CiBar lo={s.lo} hi={s.hi} mean={s.mean} />
                              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                                {pct(s.lo)}–{pct(s.hi)}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className={NUM}>
                            {s.n}
                            {s.errored > 0 && <span className="ml-1 text-level-warn">+{s.errored} err</span>}
                          </TableCell>
                          <TableCell className="hidden whitespace-nowrap text-xs text-muted-foreground md:table-cell">{fmtRange(s.started, s.completed ?? s.date)}</TableCell>
                          <TableCell className="hidden font-mono text-[11px] md:table-cell">
                            {build.hosts?.tier2?.[t.id]?.hosts.map(shortHost).join(' ') || <span className="text-muted-foreground/60">—</span>}
                          </TableCell>
                          <TableCell className="hidden lg:table-cell">
                            <EngineCell s={s} />
                          </TableCell>
                        </>
                      ) : (
                        <TableCell colSpan={6} className="text-xs whitespace-normal text-muted-foreground/70">
                          Not measured for this build
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </Card>

          <Card className="gap-0 py-0" data-testid="speedcard">
            <CardHeader className="border-b px-4 py-3">
              <CardTitle className="text-sm font-medium">Speed and quick suites</CardTitle>
            </CardHeader>
            {speedKeys.length === 0 && !build.quick.quality && !build.quick.toolEval && !build.quick.tbench && build.extra.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted-foreground">No speed or quick-suite figures on file for this build.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Measure</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                    <TableHead>Settings</TableHead>
                    <TableHead>Measured</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[
                    ...speedKeys.map((k) => ({ label: SPEED_TITLE[k], m: build.speed[k]!, f: (v: number) => fmtSpeed(k, v) })),
                    ...(build.quick.quality ? [{ label: 'Quick quality suite', m: build.quick.quality, f: (v: number) => v.toFixed(1) }] : []),
                    ...(build.quick.toolEval ? [{ label: 'Tool eval (quick)', m: build.quick.toolEval, f: (v: number) => v.toFixed(0) }] : []),
                    ...(build.quick.tbench ? [{ label: 'Terminal-Bench 2.1', m: build.quick.tbench, f: (v: number) => v.toFixed(1) }] : []),
                    ...build.extra.map((e) => ({ label: e.label, m: e, f: (v: number) => (Math.abs(v) < 1 ? v.toPrecision(3) : v.toFixed(1)) })),
                  ].map(({ label, m, f }) => (
                    <TableRow key={label}>
                      <TableCell className="text-sm">{label}</TableCell>
                      <TableCell className={NUM}>
                        <HoverCard openDelay={80} closeDelay={60}>
                          <HoverCardTrigger asChild>
                            <span tabIndex={0} className="cursor-default whitespace-nowrap rounded px-1 outline-none hover:bg-muted">
                              {f(m.value)} <span className="text-muted-foreground">{m.unit}</span>
                            </span>
                          </HoverCardTrigger>
                          <HoverCardContent side="top" className="w-80">
                            <MeasureHover title={label} m={m} build={build} format={f} />
                          </HoverCardContent>
                        </HoverCard>
                      </TableCell>
                      <TableCell className="max-w-72 truncate font-mono text-[11px] text-muted-foreground" title={m.settings}>
                        {/* phones: the settings sit under their label, left-aligned, instead of squeezed to the right */}
                        <span className="w-full text-left md:w-auto">{m.settings ?? '—'}</span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{fmtDate(m.date)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-4 md:gap-6">
          {build.hosts && (
            <Card className="gap-3 py-4" data-testid="build-hosts">
              <CardHeader className="flex flex-row items-center justify-between px-4">
                <CardTitle className="text-sm font-medium">Sparks</CardTitle>
                <span className="text-xs text-muted-foreground">{build.hosts!.groups.map(groupLabel).join(', ') || 'not on file'}</span>
              </CardHeader>
              <CardContent className="px-4">
                <HostsDetail build={build} />
              </CardContent>
            </Card>
          )}
          <Card className="gap-3 py-4" data-testid="build-history">
            <CardHeader className="flex flex-row items-center gap-2 px-4">
              <History className="size-4 text-muted-foreground" />
              <CardTitle className="text-sm font-medium">Run history</CardTitle>
              <span className="text-xs text-muted-foreground">{history.length}</span>
            </CardHeader>
            <CardContent className="px-4">
              <ol className="relative space-y-3 border-l pl-4">
                {history.map((h, i) => (
                  <li key={i} className="relative">
                    <span className={cn('absolute top-1.5 -left-[21px] size-2 rounded-full ring-2 ring-card', i === 0 ? 'bg-brand' : 'bg-muted-foreground/40')} />
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm">{h.what}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{fmtDate(h.date)}</span>
                    </div>
                    {h.result && <div className="font-mono text-[11px] text-muted-foreground">{h.result}</div>}
                    <div className="truncate font-mono text-[10.5px] text-muted-foreground/70" title={h.source.file}>
                      {h.source.file.replace(/^.*\/(results|research)\//, '…/$1/')}
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm font-medium">Sources and paper</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 px-4">
              {build.links.map((l) => (
                <div key={l.label} className="flex items-start gap-2 text-sm">
                  {l.href ? <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-brand" /> : <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                  <div className="min-w-0">
                    {l.href ? (
                      <a className="underline underline-offset-2 hover:text-brand" href={l.href} target="_blank" rel="noreferrer">
                        {l.label}
                      </a>
                    ) : (
                      <span>{l.label}</span>
                    )}
                    {l.path && <div className="break-all font-mono text-[11px] text-muted-foreground">{l.path}</div>}
                  </div>
                </div>
              ))}
              {build.notes.length > 0 && (
                <ul className="mt-3 space-y-1.5 border-t pt-3 text-xs text-muted-foreground">
                  {build.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}

function EngineCell({ s }: { s: TestScore }) {
  return (
    <HoverCard openDelay={80} closeDelay={60}>
      <HoverCardTrigger asChild>
        <span tabIndex={0} className="cursor-default rounded px-1 font-mono text-[11px] text-muted-foreground outline-none hover:bg-muted">
          {s.commit ?? '—'}
          {s.patches && <span className="ml-1">· {s.patches}</span>}
        </span>
      </HoverCardTrigger>
      <HoverCardContent side="top" align="end" className="w-96 space-y-1.5 text-xs">
        <div className="font-medium">Run setup</div>
        {[
          ['Engine commit', s.commit],
          ['Patches', s.patches],
          ['Image', s.image],
          ['Scored by', s.scorer],
          ['Judge', s.judge],
          ['Started', s.started?.replace('T', ' ')],
          ['Finished', s.completed?.replace('T', ' ')],
          ['Run labels', s.parts?.join(', ')],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <span className="shrink-0 text-muted-foreground">{k}</span>
            <span className="text-right font-mono break-all">{v || '—'}</span>
          </div>
        ))}
      </HoverCardContent>
    </HoverCard>
  )
}

/** One lane per test plus speed: a bar from each run's start to its finish, across the build's measured span (UTC). */
function RunTimeline({ build }: { build: Build }) {
  const { shortHost } = useBoard()
  const ts = (d: string) => Date.parse(d.length <= 10 ? `${d}T12:00:00Z` : `${d.slice(0, 16)}:00Z`)
  const lanes = [
    ...TESTS.filter((t) => build.tier2.tests[t.id]).map((t) => {
      const s = build.tier2.tests[t.id]!
      return { label: t.short, a: s.started ?? s.date, b: s.completed ?? s.started ?? s.date, kind: 'tier2' as const, hosts: build.hosts?.tier2?.[t.id]?.hosts ?? [] }
    }),
    ...(build.ran.speedFirst
      ? [{ label: 'Speed', a: `${build.ran.speedFirst}T00:00`, b: `${build.ran.speedLast ?? build.ran.speedFirst}T23:59`, kind: 'speed' as const, hosts: Object.values(build.hosts?.speed ?? {})[0]?.hosts ?? [] }]
      : []),
  ].filter((l): l is typeof l & { a: string } => !!l.a)
  if (lanes.length === 0) return null
  const HOUR = 3600000
  const lo0 = Math.min(...lanes.map((l) => ts(l.a)))
  const hi0 = Math.max(...lanes.map((l) => ts(l.b ?? l.a)))
  const pad = Math.max((hi0 - lo0) * 0.03, 2 * HOUR)
  const lo = lo0 - pad
  const span = hi0 + pad - lo
  const pos = (d: string) => ((ts(d) - lo) / span) * 100
  const short = span <= 3 * 24 * HOUR
  const stepMs = short ? (span <= 30 * HOUR ? 6 : 12) * HOUR : Math.ceil(span / (8 * 24 * HOUR)) * 24 * HOUR
  const first = Math.ceil(lo / stepMs) * stepMs
  const ticks: number[] = []
  for (let t = first; t <= lo + span; t += stepMs) ticks.push(t)
  const tickLabel = (t: number) => {
    const d = new Date(t)
    const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
    return short ? (d.getUTCHours() === 0 ? day : `${String(d.getUTCHours()).padStart(2, '0')}:00`) : day
  }
  return (
    <Card className="gap-3 py-4" data-testid="run-timeline">
      <CardHeader className="flex flex-row items-center justify-between px-4">
        <CardTitle className="text-sm font-medium">When and where it ran</CardTitle>
        <span className="text-xs text-muted-foreground">
          {fmtRange(new Date(lo0).toISOString(), new Date(hi0).toISOString())}, {new Date(hi0).getUTCFullYear()} (UTC){build.ran.speedFirst && ' · speed runs are dated by day only'}
        </span>
      </CardHeader>
      <CardContent className="space-y-1.5 px-4">
        {lanes.map((l) => (
          <div key={l.label} className="grid grid-cols-[4.5rem_minmax(0,1fr)_9rem] items-center gap-2">
            <span className="text-[11px] text-muted-foreground">{l.label}</span>
            <div className="relative h-3 rounded-full bg-muted/60">
              <div
                className={cn('absolute inset-y-0.5 min-w-2 rounded-full', l.kind === 'speed' ? 'bg-chart-2/45' : 'bg-brand')}
                style={{ left: `${pos(l.a)}%`, width: `${Math.max(0.6, pos(l.b ?? l.a) - pos(l.a))}%` }}
                title={`${l.label}: ${l.a.replace('T', ' ')}${l.b && l.b !== l.a ? ` to ${l.b.replace('T', ' ')}` : ''}`}
              />
            </div>
            <span className="truncate font-mono text-[10.5px] text-muted-foreground" title={l.hosts.join(' + ')}>
              {l.hosts.length ? l.hosts.map(shortHost).join(' ') : '—'}
            </span>
          </div>
        ))}
        <div className="relative mr-[9.5rem] ml-[5rem] h-4 text-[10px] text-muted-foreground">
          {ticks.map((t) => (
            <span key={t} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${((t - lo) / span) * 100}%` }}>
              {tickLabel(t)}
            </span>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
