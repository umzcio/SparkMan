import { FileText } from 'lucide-react'
import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { cn } from '@/lib/utils'
import { type Build, type Measure, type Org, type Source, type SpeedId, type TestScore, type Interval, TESTS, fmtDate, fmtRange, fmtSpeed, pct, useBoard } from './data'

/** Short display of an absolute file path: the last two segments, the rest in the hover. */
export function SourceLine({ source }: { source: Source }) {
  return (
    <div className="flex items-start gap-1.5 border-t pt-2 text-[11px] text-muted-foreground">
      <FileText className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span className="min-w-0 break-all font-mono">
        {source.file}
        {source.where && <span className="text-foreground/70"> · {source.where}</span>}
      </span>
    </div>
  )
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="text-muted-foreground">{k}</span>
      <span className="text-right font-mono tabular-nums">{v}</span>
    </div>
  )
}

/** Quant, engine and Sparks chips; the same chips everywhere a build appears. */
export function BuildChips({ build, className, compact = false }: { build: Build; className?: string; compact?: boolean }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-1', className)}>
      <Badge variant="outline" className="h-4.5 px-1.5 font-mono text-[10.5px]">{build.quant}</Badge>
      <Badge variant="secondary" className="h-4.5 px-1.5 text-[10.5px]">{build.engine}</Badge>
      {!compact && (
        <Badge variant="outline" className="h-4.5 px-1.5 font-mono text-[10.5px]">
          {build.sparks} Spark{build.sparks > 1 ? 's' : ''}
        </Badge>
      )}
      {!compact && build.origin === 'community' && (
        <Badge variant="outline" className="h-4.5 border-level-info/40 px-1.5 text-[10.5px] text-level-info">
          {build.recipeBy ?? 'community'}
        </Badge>
      )}
    </div>
  )
}

/** The org's cached Hugging Face avatar, or its initials when it has no public org. */
export function OrgLogo({ org, size = 'md', className }: { org: Org | null | undefined; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const px = { sm: 'size-3.5 text-[7px] rounded-[3px]', md: 'size-7 text-[10px] rounded-md', lg: 'size-10 text-xs rounded-lg' }[size]
  const url = org?.logo ?? null
  const initials = (org?.name ?? '?')
    .replace(/[^A-Za-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
  return url ? (
    <img src={url} alt={org?.name ?? ''} title={org?.name} className={cn('shrink-0 bg-white object-contain ring-1 ring-foreground/10', px, className)} />
  ) : (
    <span title={org?.name} className={cn('inline-flex shrink-0 items-center justify-center bg-muted font-semibold text-muted-foreground ring-1 ring-foreground/10', px, className)} aria-hidden>
      {initials}
    </span>
  )
}

/** Base model as a small label above the build name (arena puts the organization there), with the org's logo. */
export function BuildCell({ build, onOpen }: { build: Build; onOpen?: () => void }) {
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      <OrgLogo org={build.org} className="mt-0.5" />
    <div className="flex min-w-0 flex-col gap-1">
      <span className="flex flex-wrap items-center gap-1 text-[11px] leading-none text-muted-foreground">
        {build.baseModel}
        {build.origin === 'community' && build.recipeBy && (
          <span className="inline-flex items-center gap-1 text-level-info">
            · {build.builderOrg && <OrgLogo org={build.builderOrg} size="sm" />} {build.recipeBy}
          </span>
        )}
      </span>
      <button type="button" onClick={onOpen} className="w-fit text-left text-sm font-medium leading-tight underline-offset-2 hover:text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
        {build.name}
      </button>
      <BuildChips build={build} compact />
    </div>
    </div>
  )
}

/** When the build was measured: Tier 2 range on top, speed below. */
export function RanCell({ build }: { build: Build }) {
  const r = build.ran
  return (
    <div
      className="flex flex-col items-start gap-0.5 text-left text-[11.5px] leading-tight whitespace-nowrap"
      title={[r.t2First && `ZR Eval ${fmtDate(r.t2First)} to ${fmtDate(r.t2Last ?? r.t2First)}`, r.speedFirst && `speed ${fmtDate(r.speedFirst)} to ${fmtDate(r.speedLast ?? r.speedFirst)}`].filter(Boolean).join('; ')}
    >
      {r.t2First ? <span>{fmtRange(r.t2First, r.t2Last)}</span> : <span className="text-muted-foreground/50">no ZR Eval</span>}
      {r.speedFirst && <span className="text-muted-foreground">speed {fmtRange(r.speedFirst, r.speedLast)}</span>}
    </div>
  )
}

/** Which Sparks ran it (from local site data) plus TP where a source states it. */
export function HostsCell({ build }: { build: Build }) {
  const { shortHost, groupLabel } = useBoard()
  const h = build.hosts
  const tp = build.tp ? `TP${build.tp.tp}${build.tp.ep ? `/EP${build.tp.ep}` : ''}` : null
  if (!h || h.hosts.length === 0)
    return (
      <span className="block text-left text-[11px] leading-tight text-muted-foreground/60" title="No host on file for this build">
        {build.sparks} Spark{build.sparks > 1 ? 's' : ''}, hosts not on file{tp && <span className="ml-1 font-mono text-muted-foreground">{tp}</span>}
      </span>
    )
  const short = h.hosts.map(shortHost)
  return (
    <HoverCard openDelay={80} closeDelay={60}>
      <HoverCardTrigger asChild>
        <span tabIndex={0} className="flex cursor-default flex-col items-start gap-0.5 rounded px-0.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50">
          <span className="font-mono text-[11px] leading-tight whitespace-nowrap">
            {short.slice(0, 2).join(' ')}
            {short.length > 2 && <span className="text-muted-foreground"> +{short.length - 2}</span>}
          </span>
          <span className="text-[10.5px] leading-tight text-muted-foreground">
            {build.sparks > 1 ? `${build.sparks}× · ` : ''}
            {h.groups.map(groupLabel).join(', ')}
            {tp && <span className="font-mono">· {tp}</span>}
          </span>
        </span>
      </HoverCardTrigger>
      <HoverCardContent side="top" className="w-96 space-y-2">
        <HostsDetail build={build} />
      </HoverCardContent>
    </HoverCard>
  )
}

export function HostsDetail({ build }: { build: Build }) {
  const h = build.hosts
  if (!h) return <p className="text-xs text-muted-foreground">No host on file for this build.</p>
  return (
    <div className="space-y-2 text-xs">
      <div className="font-medium">Where {build.name} ran</div>
      <div className="space-y-1">
        {TESTS.map((t) => {
          const x = h.tier2?.[t.id]
          if (!build.tier2.tests[t.id]) return null
          return (
            <div key={t.id} className="flex justify-between gap-3">
              <span className="text-muted-foreground">{t.short}</span>
              <span className="text-right font-mono">{x && x.hosts.length ? x.hosts.join(' + ') : <span className="text-muted-foreground/60">not on file</span>}</span>
            </div>
          )
        })}
        {Object.entries(h.speed ?? {}).slice(0, 1).map(([k, x]) => (
          <div key={k} className="flex justify-between gap-3">
            <span className="text-muted-foreground">Speed</span>
            <span className="text-right font-mono">{x.hosts.join(' + ')}</span>
          </div>
        ))}
      </div>
      {build.tp && (
        <p className="text-muted-foreground">
          TP {build.tp.tp}
          {build.tp.ep ? ` / EP ${build.tp.ep}` : ''} · <span className="font-mono text-[10.5px]">{build.tp.source.file.split('/').slice(-2).join('/')} {build.tp.source.where}</span>
        </p>
      )}
      <p className="border-t pt-2 text-[11px] text-muted-foreground">From run records (SparkMan results and the imported run manifests); blank where none names a host.</p>
    </div>
  )
}

export function ScoreHover({ title, score, build }: { title: string; score: TestScore; build: Build }) {
  return (
    <div className="space-y-2" data-testid="score-hover">
      <div>
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">{build.name}</div>
      </div>
      <div className="font-mono text-2xl font-semibold tabular-nums">
        {pct(score.mean)}
        <span className="ml-1 text-sm font-normal text-muted-foreground">%</span>
      </div>
      <div className="space-y-1">
        <Row k="95% interval" v={`${pct(score.lo)} – ${pct(score.hi)}`} />
        <Row k="Items scored" v={score.n} />
        {score.errored > 0 && <Row k="Errored (left out)" v={<span className="text-level-warn">{score.errored}</span>} />}
        <Row k="Suite" v={score.suite} />
        <Row k="Sampling" v="T 0.6 · top-p 0.95 · 32K out" />
        <Row k="Run label" v={<span className="break-all">{score.label}</span>} />
        <Row k="Finished" v={fmtDate(score.date)} />
      </div>
      {score.flags && score.flags.length > 0 && (
        <ul className="space-y-1 rounded-md bg-level-warn/10 px-2 py-1.5 text-[11px] text-level-warn">
          {score.flags.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      <SourceLine source={score.source} />
    </div>
  )
}

export function MeasureHover({ title, m, build, format }: { title: string; m: Measure; build: Build; format: (v: number) => string }) {
  return (
    <div className="space-y-2" data-testid="measure-hover">
      <div>
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">{build.name}</div>
      </div>
      <div className="font-mono text-2xl font-semibold tabular-nums">
        {format(m.value)}
        <span className="ml-1 text-sm font-normal text-muted-foreground">{m.unit}</span>
      </div>
      <div className="space-y-1">
        {m.n !== undefined && <Row k="Items" v={m.n} />}
        <Row k="Measured" v={fmtDate(m.date)} />
      </div>
      {m.settings && <p className="rounded-md bg-surface-2 px-2 py-1.5 font-mono text-[11px] leading-relaxed">{m.settings}</p>}
      {m.note && <p className="text-[11px] text-muted-foreground">{m.note}</p>}
      <SourceLine source={m.source} />
    </div>
  )
}

function Cell({ children, hover, best, testId }: { children: ReactNode; hover: ReactNode; best?: boolean; testId?: string }) {
  return (
    <HoverCard openDelay={80} closeDelay={60}>
      <HoverCardTrigger asChild>
        <span
          tabIndex={0}
          data-testid={testId}
          data-best={best ? '' : undefined}
          className={cn(
            'inline-flex cursor-default items-baseline justify-end gap-1 rounded px-1 font-mono tabular-nums outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50',
            best && 'bg-brand/10 font-semibold text-brand hover:bg-brand/15',
          )}
        >
          {children}
        </span>
      </HoverCardTrigger>
      <HoverCardContent side="top" className="w-80">
        {hover}
      </HoverCardContent>
    </HoverCard>
  )
}

const Empty = () => <span className="px-1 font-mono text-muted-foreground/50" aria-label="not measured">—</span>

/** A Tier 2 percentage, optionally with its ± half-interval. */
export function ScoreCell({ build, score, title, best, withCi = false, testId }: { build: Build; score: TestScore | Interval | undefined | null; title: string; best?: boolean; withCi?: boolean; testId?: string }) {
  if (!score) return <Empty />
  const half = ((score.hi - score.lo) / 2) * 100
  const flagged = 'flags' in score && score.flags && score.flags.length > 0
  const hover =
    'source' in score ? (
      <ScoreHover title={title} score={score as TestScore} build={build} />
    ) : (
      <IntervalHover title={title} iv={score} build={build} />
    )
  return (
    <Cell hover={hover} best={best} testId={testId}>
      {pct(score.mean)}
      {withCi && <span className="text-[10.5px] font-normal text-muted-foreground">±{half.toFixed(1)}</span>}
      {flagged && <span className="size-1.5 self-center rounded-full bg-level-warn" aria-label="see notes" />}
    </Cell>
  )
}

function IntervalHover({ title, iv, build }: { title: string; iv: Interval; build: Build }) {
  const tests = Object.entries(build.tier2.tests)
  return (
    <div className="space-y-2">
      <div>
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">{build.name}</div>
      </div>
      <div className="font-mono text-2xl font-semibold tabular-nums">
        {pct(iv.mean)}
        <span className="ml-1 text-sm font-normal text-muted-foreground">%</span>
      </div>
      <div className="space-y-1">
        <Row k="95% interval" v={`${pct(iv.lo)} – ${pct(iv.hi)}`} />
        <Row k="Items scored" v={iv.n.toLocaleString('en-US')} />
        <Row k="Tests in this build" v={`${tests.length} of 8`} />
      </div>
      <p className="text-[11px] text-muted-foreground">
        Unweighted mean of this build's test scores; the interval combines each test's standard error. Hover a single test's cell for its run and file.
      </p>
    </div>
  )
}

export function SpeedCell({ build, k, best, testId }: { build: Build; k: SpeedId; best?: boolean; testId?: string }) {
  const m = build.speed[k]
  if (!m) return <Empty />
  const f = (v: number) => fmtSpeed(k, v)
  return (
    <Cell hover={<MeasureHover title={SPEED_TITLE[k]} m={m} build={build} format={f} />} best={best} testId={testId}>
      {f(m.value)}
    </Cell>
  )
}

export function QuickCell({ build, k, title }: { build: Build; k: 'quality' | 'toolEval' | 'tbench'; title: string }) {
  const m = build.quick[k]
  if (!m) return <Empty />
  const f = (v: number) => v.toFixed(1)
  return <Cell hover={<MeasureHover title={title} m={m} build={build} format={f} />}>{f(m.value)}</Cell>
}

export const SPEED_TITLE: Record<SpeedId, string> = {
  decode1: 'Decode, 1 stream',
  decode2: 'Decode, 2 streams (total)',
  decode4: 'Decode, 4 streams (total)',
  prose1: 'Decode, prose at T=1, 1 stream',
  prose2: 'Decode, prose at T=1, 2 streams (total)',
  prose4: 'Decode, prose at T=1, 4 streams (total)',
  prefill8k: 'Prefill at 8K',
  ttft: 'Time to first token, ~8K prompt',
}
