import { ArrowDown, ArrowUp, Award, Gauge, Info, Layers, Search, Sigma } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { StatTile } from '@/components/stat-tile'
import { Card } from '@/components/ui/card'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { stagger } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { BuildCell, HostsCell, QuickCell, RanCell, ScoreCell, SpeedCell } from './cells'
import {
  P_BEST, RANK_KEY, SPEED_LABEL, TABS, TESTS, bestOf, fmtSpeed, interval, isSpeed, lowerIsBetter, pct, rankBuilds, useBoard, valueOf,
  type Best, type Build, type ColKey, type SpeedId, type Tab, type TestId,
} from './data'
import { applyFilters, type Filters } from './filters'
import { QualitySpeedScatter } from './scatter'

interface Col {
  key: ColKey | 'measured' | 'sparks' | 'hosts'
  label: string
  title: string
  group: 'ZR Eval Suite (%)' | 'Quick suites' | 'Agentic' | 'Speed (tok/s)' | 'Decode (tok/s)' | 'Prose at T=1 (tok/s)' | '8K prompt' | ''
  render: (b: Build, best: boolean) => ReactNode
}

const testCol = (id: TestId): Col => {
  const t = TESTS.find((x) => x.id === id)!
  return { key: id, label: t.short, title: `${t.label} · ${t.items}`, group: 'ZR Eval Suite (%)', render: (b, best) => <ScoreCell build={b} score={b.tier2.tests[id]} title={t.label} best={best} /> }
}
const catCol = (k: 'overall' | 'reasoning' | 'tools', label: string, ci = true): Col => ({
  key: k,
  label,
  title: TABS.find((t) => t.id === k)?.blurb ?? label,
  group: 'ZR Eval Suite (%)',
  render: (b, best) => <ScoreCell build={b} score={interval(b, k)} title={k === 'overall' ? 'ZR Eval overall' : label} best={best} withCi={ci} testId={`score-${k}`} />,
})
const speedCol = (k: SpeedId, label: string, title: string, group: Col['group'] = 'Speed (tok/s)'): Col => ({
  key: k,
  label,
  title,
  group,
  render: (b, best) => <SpeedCell build={b} k={k} best={best} />,
})
const quickCol = (k: 'quality' | 'toolEval' | 'tbench', label: string, title: string): Col => ({ key: k, label, title, group: k === 'tbench' ? 'Agentic' : 'Quick suites', render: (b) => <QuickCell build={b} k={k} title={title} /> })
const ranCol: Col = {
  key: 'measured',
  label: 'Ran',
  title: 'ZR Eval Suite: first test started to last test finished. Speed: the date of the speed figures. Hover a date for the year.',
  group: '',
  render: (b) => <RanCell build={b} />,
}
const hostsCol: Col = {
  key: 'hosts',
  label: 'Sparks',
  title: 'Which Sparks ran it, their group from the fleet config, and TP. Hover for each test.',
  group: '',
  render: (b) => <HostsCell build={b} />,
}

/** older figures weren't all measured alike, so the cell has the last word */
const CODE = 'Code at temperature 0, unless a figure’s own settings say otherwise.'
const PROSE = 'Prose at temperature 1, with the server’s default thinking: closer to chat, and harder for a draft model to guess than code at 0.'
const SPEED_COLS = [
  speedCol('decode1', '1×', `Decode tok/s, 1 stream. ${CODE}`),
  speedCol('decode4', '4×', `Decode tok/s, 4 streams in total. ${CODE}`),
  speedCol('prefill8k', 'Pre 8K', 'Prefill tok/s at an 8K prompt'),
  speedCol('ttft', 'TTFT 8K', 'Time to first token at an ~8K prompt, cold'),
]

const COLUMNS: Record<Tab, Col[]> = {
  overall: [
    catCol('overall', 'Overall'),
    ...(['gpqa', 'mmlu_pro', 'aime2025', 'ifeval', 'livebench_coding', 'bfcl_live', 'bfcl_multi_turn', 'ruler'] as TestId[]).map(testCol),
    ...SPEED_COLS,
    ranCol,
    hostsCol,
  ],
  reasoning: [catCol('reasoning', 'Reasoning'), testCol('gpqa'), testCol('mmlu_pro'), testCol('aime2025'), catCol('overall', 'Overall', false), SPEED_COLS[0], ranCol, hostsCol],
  coding: [{ ...testCol('livebench_coding'), label: 'LiveBench', render: (b, best) => <ScoreCell build={b} score={b.tier2.tests.livebench_coding} title="LiveBench coding" best={best} withCi /> }, quickCol('tbench', 'T-Bench', 'Terminal-Bench 2.1, Terminus 2 agent, 6× limits (% of 89 tasks)'), quickCol('quality', 'Qual', 'SparkMan quick quality suite (%)'), catCol('overall', 'Overall', false), SPEED_COLS[0], ranCol, hostsCol],
  tools: [catCol('tools', 'Tool use'), testCol('bfcl_live'), testCol('bfcl_multi_turn'), quickCol('toolEval', 'Tool eval', 'SparkMan tool-eval quick suite (score)'), catCol('overall', 'Overall', false), SPEED_COLS[0], ranCol, hostsCol],
  speed: [
    speedCol('decode1', '1×', `Decode tok/s, 1 stream. ${CODE}`, 'Decode (tok/s)'),
    speedCol('decode2', '2×', `Decode tok/s, 2 streams in total. ${CODE}`, 'Decode (tok/s)'),
    speedCol('decode4', '4×', `Decode tok/s, 4 streams in total. ${CODE}`, 'Decode (tok/s)'),
    speedCol('prose1', '1×', `Decode tok/s, 1 stream. ${PROSE}`, 'Prose at T=1 (tok/s)'),
    speedCol('prose2', '2×', `Decode tok/s, 2 streams in total. ${PROSE}`, 'Prose at T=1 (tok/s)'),
    speedCol('prose4', '4×', `Decode tok/s, 4 streams in total. ${PROSE}`, 'Prose at T=1 (tok/s)'),
    speedCol('prefill8k', 'Prefill', 'Prefill tok/s at an 8K prompt', '8K prompt'),
    speedCol('ttft', 'TTFT', 'Time to first token at an ~8K prompt, cold', '8K prompt'),
    catCol('overall', 'Overall', false),
    ranCol,
    hostsCol,
  ],
}

function ColHead({ col, best, sort, onSort }: { col: Col; best?: Best; sort: Sort; onSort: (k: Col['key']) => void }) {
  const { buildById } = useBoard()
  const active = sort.key === col.key
  return (
    <TableHead className={cn('px-1 text-right', (col.key === 'measured' || col.key === 'hosts') && 'pl-2 text-left')}>
      <HoverCard openDelay={150} closeDelay={60}>
        <HoverCardTrigger asChild>
          <button type="button" onClick={() => onSort(col.key)} className={cn('inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1 text-xs hover:text-foreground', active ? 'text-foreground' : 'text-muted-foreground')}>
            {col.label}
            {active && (sort.dir === 'desc' ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
          </button>
        </HoverCardTrigger>
        <HoverCardContent side="top" className="w-72 space-y-1.5 text-xs">
          <div className="font-medium">{col.title}</div>
          {best && (
            <p className={cn('flex items-start gap-1.5', best.id ? 'text-brand' : 'text-muted-foreground')}>
              <Award className="mt-0.5 size-3 shrink-0" />
              <span>{best.id ? `Best marked: ${buildById(best.id)?.name}. ${best.note}` : `Nothing marked. ${best.note}`}</span>
            </p>
          )}
        </HoverCardContent>
      </HoverCard>
    </TableHead>
  )
}

interface Sort {
  key: Col['key'] | 'rank'
  dir: 'asc' | 'desc'
}

export function LeaderboardView({ tab, onTab, filters, onFilters, onOpen }: { tab: Tab; onTab: (t: Tab) => void; filters: Filters; onFilters: (f: Filters) => void; onOpen: (id: string) => void }) {
  const board = useBoard()
  const [sort, setSort] = useState<Sort>({ key: 'rank', dir: 'asc' })
  const shown = useMemo(() => applyFilters(board.builds, filters), [board.builds, filters])
  const rankKey = RANK_KEY[tab]
  const ranked = useMemo(() => rankBuilds(shown, rankKey), [shown, rankKey])
  const cols = COLUMNS[tab]
  const bests = useMemo(() => Object.fromEntries(cols.filter((c) => c.group !== '').map((c) => [c.key, bestOf(shown, c.key as ColKey, board.data.pairs)])), [cols, shown, board.data.pairs])

  const rows = useMemo(() => {
    if (sort.key === 'rank') return sort.dir === 'asc' ? ranked : [...ranked].reverse()
    const k = sort.key
    const v = (b: Build) => (k === 'measured' ? (b.measured ? Date.parse(b.measured) : null) : k === 'sparks' ? b.sparks : k === 'hosts' ? (b.hosts?.hosts.length ?? null) : valueOf(b, k))
    return [...ranked].sort((a, b) => {
      const x = v(a.build)
      const y = v(b.build)
      if (x === null && y === null) return 0
      if (x === null) return 1
      if (y === null) return -1
      return sort.dir === 'desc' ? y - x : x - y
    })
  }, [ranked, sort])

  const onSort = (key: Sort['key']) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: key === 'rank' || lowerIsBetter(key as ColKey) ? 'asc' : 'desc' }))

  const groups = cols.reduce<{ group: string; span: number }[]>((acc, c) => {
    const last = acc[acc.length - 1]
    if (last && last.group === c.group) last.span++
    else acc.push({ group: c.group, span: 1 })
    return acc
  }, [])
  const unranked = ranked.filter((r) => r.rank === null).length

  return (
    <div className="flex flex-col gap-4 md:gap-6">
      <Picks />
      <Card className="gap-0 py-0" data-testid="leaderboard">
        <div className="flex flex-col gap-3 border-b px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs value={tab} onValueChange={(v) => onTab(v as Tab)}>
              <TabsList aria-label="Category">
                {TABS.map((t) => (
                  <TabsTrigger key={t.id} value={t.id} className="px-3" data-testid={`lb-tab-${t.id}`}>
                    {t.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <MethodNote />
          </div>
          <FilterBar filters={filters} onFilters={onFilters} />
          <p className="text-xs text-muted-foreground">
            {TABS.find((t) => t.id === tab)?.blurb}. {shown.length} of {board.builds.length} builds shown
            {unranked > 0 && `; ${unranked} lack this measurement and sit unranked at the bottom`}.
          </p>
        </div>
        <div className="hidden md:block">
        <Table className="text-sm" stack={false}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead colSpan={2} className="h-7" />
              {groups.map((g, i) => (
                <TableHead key={i} colSpan={g.span} className={cn('h-7 text-center text-[11px] font-normal tracking-wide text-muted-foreground uppercase', g.group && 'border-l')}>
                  {g.group}
                </TableHead>
              ))}
            </TableRow>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-10 pl-3">
                <button type="button" onClick={() => onSort('rank')} className={cn('inline-flex items-center gap-0.5 text-xs', sort.key === 'rank' ? 'text-foreground' : 'text-muted-foreground')}>
                  Rank
                  {sort.key === 'rank' && (sort.dir === 'asc' ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
                </button>
              </TableHead>
              <TableHead className="min-w-52 text-xs">Build</TableHead>
              {cols.map((c) => (
                <ColHead key={c.key} col={c} best={bests[c.key]} sort={sort as Sort} onSort={onSort} />
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ build, rank }, i) => (
              <TableRow key={build.id} data-testid="lb-row" className="enter-fade-up cursor-pointer" style={stagger(Math.min(i, 12))} onClick={(e) => (e.target as HTMLElement).closest('button,[tabindex]') === null && onOpen(build.id)}>
                <TableCell className="pl-3 font-mono tabular-nums">
                  {rank === null ? (
                    <span className="text-muted-foreground/60">—</span>
                  ) : (
                    <span className={cn('inline-flex min-w-6 justify-center rounded px-1', rank === 1 && 'bg-brand/10 font-semibold text-brand')}>{rank}</span>
                  )}
                </TableCell>
                <TableCell className="min-w-64 whitespace-normal">
                  <BuildCell build={build} onOpen={() => onOpen(build.id)} />
                </TableCell>
                {cols.map((c) => (
                  <TableCell key={c.key} className={cn('px-1 text-right text-[13px]', (c.key === 'measured' || c.key === 'hosts') && 'pl-2 text-left', c.key === 'hosts' && 'w-36 max-w-36 whitespace-normal', c.key === rankKey && 'bg-muted/40')}>
                    {c.render(build, bests[c.key]?.id === build.id)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={cols.length + 2} className="py-10 text-center text-sm text-muted-foreground">
                  No build matches these filters.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        </div>
        <ul className="divide-y md:hidden" data-testid="lb-list">
          {rows.map(({ build, rank }) => (
            <li key={build.id} className="flex flex-col gap-2 px-4 py-3" data-testid="lb-row">
              <div className="flex items-start gap-3">
                <span className={cn('mt-3 inline-flex min-w-6 justify-center rounded px-1 font-mono text-sm tabular-nums', rank === 1 ? 'bg-brand/10 font-semibold text-brand' : rank === null && 'text-muted-foreground/60')}>{rank ?? '—'}</span>
                <div className="min-w-0 flex-1">
                  <BuildCell build={build} onOpen={() => onOpen(build.id)} />
                </div>
                <div className="shrink-0 text-right text-base">{cols[0].render(build, bests[cols[0].key]?.id === build.id)}</div>
              </div>
              <dl className="ml-9 grid grid-cols-4 gap-x-2 gap-y-1 text-[11px]">
                {cols.slice(1).filter((c) => c.key !== 'measured' && c.key !== 'hosts' && !(c.group === 'Prose at T=1 (tok/s)' && valueOf(build, c.key as ColKey) === null)).map((c) => (
                  <div key={c.key} className="flex flex-col">
                    <dt className="text-muted-foreground">{isSpeed(c.key as ColKey) ? SPEED_LABEL[c.key as SpeedId] : c.label}</dt>
                    <dd className="text-[12px] [&>span]:justify-start [&>span]:px-0">{c.render(build, bests[c.key]?.id === build.id)}</dd>
                  </div>
                ))}
              </dl>
              <div className="ml-9 flex items-start justify-between gap-3 border-t pt-2">
                <RanCell build={build} />
                <HostsCell build={build} />
              </div>
            </li>
          ))}
        </ul>
      </Card>
      <QualitySpeedScatter builds={shown} tab={tab} onOpen={onOpen} />
    </div>
  )
}

function FilterBar({ filters, onFilters }: { filters: Filters; onFilters: (f: Filters) => void }) {
  const { families, engines, sparks, hostGroups, groupLabel } = useBoard()
  const set = (p: Partial<Filters>) => onFilters({ ...filters, ...p })
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="lb-filters">
      <label className="flex h-8 min-w-[14rem] flex-1 items-center rounded-lg border bg-card focus-within:ring-2 focus-within:ring-ring/50 sm:max-w-72">
        <Search className="ml-2.5 size-3.5 shrink-0 text-muted-foreground" />
        <input value={filters.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search builds, quants, engines" aria-label="Search builds" spellCheck={false} className="w-full bg-transparent px-2 text-sm outline-none placeholder:text-muted-foreground" />
      </label>
      <FilterSelect label="Base model" value={filters.base} options={families} onChange={(base) => set({ base })} width="w-44" />
      <FilterSelect label="Engine" value={filters.engine} options={engines} onChange={(engine) => set({ engine })} width="w-36" />
      <FilterSelect label="Sparks" value={filters.sparks} options={sparks.map(String)} render={(s) => `${s} Spark${s === '1' ? '' : 's'}`} onChange={(sparks) => set({ sparks })} width="w-36" />
      {hostGroups.length > 0 && (
        <FilterSelect label="Spark group" value={filters.group} options={[...hostGroups, 'none']} render={(g) => (g === 'none' ? 'Hosts not on file' : `Ran on: ${groupLabel(g)}`)} onChange={(group) => set({ group })} width="w-40" />
      )}
      <ToggleGroup type="single" variant="outline" size="sm" value={filters.origin} onValueChange={(v) => v && set({ origin: v as Filters['origin'] })} aria-label="Who built it">
        {(['all', 'ours', 'community'] as const).map((o) => (
          <ToggleGroupItem key={o} value={o} className="px-3 text-xs capitalize data-[state=on]:text-brand">
            {o}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}

function FilterSelect({ label, value, options, onChange, render = (s) => s, width }: { label: string; value: string; options: string[]; onChange: (v: string) => void; render?: (s: string) => string; width: string }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className={cn('h-8 text-xs', width)} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{label === 'Sparks' ? 'All Spark counts' : label === 'Spark group' ? 'All Spark groups' : `All ${label.toLowerCase()}s`}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {render(o)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function MethodNote() {
  return (
    <HoverCard openDelay={80} closeDelay={60}>
      <HoverCardTrigger asChild>
        <button type="button" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground" data-testid="lb-method">
          <Info className="size-3.5" />
          How ranks and marks work
        </button>
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="end" className="w-96 space-y-2 text-xs leading-relaxed">
        <p>
          <span className="font-medium">Shared ranks.</span> A build's rank is 1 + the number of builds clearly ahead of it. For scores, clearly ahead means the other build's 95% interval sits wholly above
          this one's, so overlapping builds share a rank (the way arena.ai ranks). For speed, ahead by more than 3%.
        </p>
        <p>
          <span className="font-medium">Best marks</span> (green). ZR Eval Suite: the top build is marked only if an exact sign test over the items both builds answered, against the next build, gives p &lt; {P_BEST}.
          Speed: only a lead of 3% or more. The quick suites keep no paired items, so they are never marked. Hover a column head to see why it is or isn't marked.
        </p>
        <p>
          <span className="font-medium">Missing tests</span> are never filled in. A build without all 8 ZR Eval Suite tests has no Overall and sits unranked on that tab.
        </p>
        <p>
          <span className="font-medium">Intervals</span>: normal 95% intervals from item-level results (AIME's 4 samples per problem averaged first). Speed numbers come from different harnesses; each cell's hover
          names its settings and file.
        </p>
        <p>
          <span className="font-medium">Two decode figures.</span> Builds are ranked on code at temperature 0. The speed suite also decodes prose at temperature 1, as sparkDash's decode bench does by default. That bench has its own
          prompt, turns thinking on and writes 400 tokens where this one writes 256, so the two are not the same test.
        </p>
      </HoverCardContent>
    </HoverCard>
  )
}

function Picks() {
  const { builds, data } = useBoard()
  const overall = rankBuilds(builds, 'overall').filter((r) => r.rank === 1)
  const fast = rankBuilds(builds, 'decode1')[0]
  const one = rankBuilds(
    builds.filter((b) => b.sparks === 1),
    'overall',
  ).filter((r) => r.rank === 1)
  const items = builds.reduce((s, b) => s + Object.values(b.tier2.tests).reduce((t, x) => t + (x?.n ?? 0), 0), 0)
  const tied = (n: number) => (n > 1 ? ` · shares rank 1 with ${n - 1}` : '')
  const big = 'block truncate text-base'
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" data-testid="lb-picks">
      <StatTile className="enter-fade-up" style={stagger(0)} label="Top ZR Eval overall" icon={Award} tone="brand" value={<span className={big}>{overall[0]?.build.name ?? '—'}</span>} hint={overall[0] ? `${pct(overall[0].value! / 100)}%${tied(overall.length)}` : undefined} />
      <StatTile className="enter-fade-up" style={stagger(1)} label="Fastest decode, 1 stream" icon={Gauge} value={<span className={big}>{fast?.value != null ? `${fmtSpeed('decode1', fast.value)} tok/s` : '—'}</span>} hint={fast?.build.name} />
      <StatTile className="enter-fade-up" style={stagger(2)} label="Best overall on 1 Spark" icon={Layers} value={<span className={big}>{one[0]?.build.name ?? '—'}</span>} hint={one[0] ? `${pct(one[0].value! / 100)}%${tied(one.length)}` : undefined} />
      <StatTile className="enter-fade-up" style={stagger(3)} label="Evidence on file" icon={Sigma} value={<span className={big}>{items.toLocaleString('en-US')} items</span>} hint={`${builds.length} builds · ZR Eval Suite ${data.suite}`} />
    </div>
  )
}
