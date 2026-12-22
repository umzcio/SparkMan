import { ClipboardCopy, Plus, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'
import { BuildChips, OrgLogo } from './cells'
import { compareTable } from './export'
import { fmtRange, P_BEST, SPEED_LEAD, TESTS, type Build, type ColKey, type SpeedId, fmtP, fmtSpeed, interval, lowerIsBetter, pct, speedKeys, useBoard } from './data'

const NUM = 'text-right font-mono tabular-nums'

function Picker({ value, onChange, onRemove, taken }: { value: string; onChange: (id: string) => void; onRemove?: () => void; taken: string[] }) {
  const { families, builds } = useBoard()
  return (
    <div className="flex items-center gap-1">
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger size="sm" className="h-8 w-60 text-xs" aria-label="Build">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {families.map((f) => (
            <SelectGroup key={f}>
              <SelectLabel>{f}</SelectLabel>
              {builds.filter((b) => b.baseModel === f).map((b) => (
                <SelectItem key={b.id} value={b.id} disabled={taken.includes(b.id) && b.id !== value}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {onRemove && (
        <Button variant="ghost" size="icon-sm" onClick={onRemove} aria-label="Remove build">
          <X />
        </Button>
      )}
    </div>
  )
}

/** Delta of b against the baseline a, with the paired sign test where both answered the same items. */
function Delta({ a, b, k }: { a: Build; b: Build; k: ColKey }) {
  const { pairTest } = useBoard()
  const ia = interval(a, k)
  const ib = interval(b, k)
  if (!ia || !ib) return <span className="text-muted-foreground/50">—</span>
  const d = (ib.mean - ia.mean) * 100
  const pt = pairTest(b.id, a.id, k)
  const sig = pt !== null && pt.p < P_BEST
  return (
    <span className="inline-flex items-baseline gap-1.5 leading-tight">
      <span className={cn(sig ? (d > 0 ? 'font-semibold text-brand' : 'font-semibold text-level-error') : 'text-muted-foreground')}>
        Δ {d > 0 ? '+' : ''}
        {d.toFixed(1)}
      </span>
      <span className="text-[10px] text-muted-foreground">{pt ? `p ${fmtP(pt.p)}` : 'no shared items'}</span>
    </span>
  )
}

function SpeedDelta({ a, b, k }: { a: Build; b: Build; k: SpeedId }) {
  const va = a.speed[k]?.value
  const vb = b.speed[k]?.value
  if (!va || !vb) return <span className="text-muted-foreground/50">—</span>
  const r = vb / va
  const better = lowerIsBetter(k) ? r <= 1 / SPEED_LEAD : r >= SPEED_LEAD
  const worse = lowerIsBetter(k) ? r >= SPEED_LEAD : r <= 1 / SPEED_LEAD
  const d = (r - 1) * 100
  return (
    <span className={cn(better ? 'font-semibold text-brand' : worse ? 'font-semibold text-level-error' : 'text-muted-foreground')}>
      Δ {d > 0 ? '+' : ''}
      {d.toFixed(0)}%
    </span>
  )
}

export function CompareView({ ids, onIds, onOpen }: { ids: string[]; onIds: (ids: string[]) => void; onOpen: (id: string) => void }) {
  const board = useBoard()
  const { shortHost } = board
  const builds = ids.map(board.buildById).filter((b): b is Build => b !== null)
  const [base, ...others] = builds
  const set = (i: number, id: string) => onIds(ids.map((x, j) => (j === i ? id : x)))
  const shared = TESTS.filter((t) => builds.every((b) => b.tier2.tests[t.id]))

  // each build's cell carries its delta against the baseline underneath, so the table stays narrow on phones
  const row = (label: ReactNode, cells: ReactNode[], deltas: ReactNode[], key: string, emphasis = false) => (
    <TableRow key={key} className={cn(emphasis && 'bg-muted/40')}>
      <TableCell className={cn('text-[13px] whitespace-normal md:text-sm', emphasis && 'font-medium')}>{label}</TableCell>
      {cells.map((c, i) => (
        <TableCell key={i} className={cn(NUM, 'text-[13px] md:text-sm')}>
          <div className="flex flex-col items-end gap-0.5">
            <span>{c}</span>
            {i > 0 && <span className="text-[11px]">{deltas[i - 1]}</span>}
          </div>
        </TableCell>
      ))}
    </TableRow>
  )

  return (
    <div className="flex flex-col gap-4 md:gap-6" data-testid="compare">
      <Card className="gap-3 py-4">
        <CardHeader className="px-4">
          <CardTitle className="text-sm font-medium">Compare builds</CardTitle>
          <CardDescription className="text-xs">
            Pick two or three builds. Deltas are against the first. A ZR Eval delta is colored only when the paired sign test over the items both builds answered gives p &lt; {P_BEST}; a speed delta only past 3%. Only
            tests both builds ran are compared ({shared.length} of 8 shared here); with none shared, no winner is named.
          </CardDescription>
        </CardHeader>
        <div className="flex flex-wrap items-center gap-2 px-4">
          {ids.map((id, i) => (
            <Picker key={i} value={id} taken={ids} onChange={(v) => set(i, v)} onRemove={ids.length > 2 ? () => onIds(ids.filter((_, j) => j !== i)) : undefined} />
          ))}
          {ids.length < 3 && (
            <Button variant="outline" size="sm" className="h-8" onClick={() => onIds([...ids, board.builds.find((b) => !ids.includes(b.id))!.id])}>
              <Plus />
              Add a build
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-8 sm:ml-auto"
            data-testid="export-table"
            onClick={() =>
              void navigator.clipboard.writeText(compareTable(board, builds)).then(
                () => toast.success('Copied as a site table (MDX)'),
                () => toast.error('Could not copy to the clipboard'),
              )
            }
          >
            <ClipboardCopy />
            Copy as site table
          </Button>
        </div>
      </Card>

      {base && (
        <Card className="gap-0 py-0">
          <Table stack={false}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-28 md:w-60" />
                {builds.map((b, i) => (
                  <TableHead key={b.id} className="h-auto py-3 text-right align-top">
                    <div className="flex flex-col items-end gap-1">
                      <span className="flex items-center gap-1.5 text-[11px] font-normal text-muted-foreground">
                        {i === 0 ? 'baseline' : b.baseModel}
                        <OrgLogo org={b.org} size="sm" />
                      </span>
                      <button type="button" className="text-right text-[13px] font-medium whitespace-normal hover:text-brand hover:underline md:text-sm" onClick={() => onOpen(b.id)}>
                        {b.name}
                      </button>
                      <BuildChips build={b} className="hidden justify-end md:flex" />
                    </div>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {row('ZR Eval overall', builds.map((b) => {
                const o = b.tier2.categories.overall
                return o ? <span>{pct(o.mean)} <span className="text-[10.5px] text-muted-foreground">±{(((o.hi - o.lo) / 2) * 100).toFixed(1)}</span></span> : <span className="text-muted-foreground/50">—</span>
              }), others.map((b) => <Delta key={b.id} a={base} b={b} k="overall" />), 'overall', true)}
              {(['reasoning', 'tools'] as const).map((k) =>
                row(k === 'reasoning' ? 'Reasoning' : 'Tool use', builds.map((b) => pct(interval(b, k)?.mean)), others.map((b) => <Delta key={b.id} a={base} b={b} k={k} />), k),
              )}
              {TESTS.map((t) =>
                row(
                  <span className="pl-3 text-muted-foreground">{t.label}</span>,
                  builds.map((b) => {
                    const s = b.tier2.tests[t.id]
                    return s ? pct(s.mean) : <span className="text-muted-foreground/50">—</span>
                  }),
                  others.map((b) => <Delta key={b.id} a={base} b={b} k={t.id} />),
                  t.id,
                ),
              )}
              {speedKeys(builds).map((k) =>
                row(
                  {
                    decode1: 'Decode 1 stream (tok/s)', decode2: 'Decode 2 streams (tok/s)', decode4: 'Decode 4 streams (tok/s)',
                    prose1: 'Prose at T=1, 1 stream (tok/s)', prose2: 'Prose at T=1, 2 streams (tok/s)', prose4: 'Prose at T=1, 4 streams (tok/s)', prefill8k: 'Prefill 8K (tok/s)', ttft: 'TTFT',
                  }[k],
                  builds.map((b) => fmtSpeed(k, b.speed[k]?.value)),
                  others.map((b) => <SpeedDelta key={b.id} a={base} b={b} k={k} />),
                  k,
                ),
              )}
              {row('ZR Eval ran', builds.map((b) => <span key={b.id} className="text-xs">{b.ran.t2First ? fmtRange(b.ran.t2First, b.ran.t2Last) : '—'}</span>), [], 'ran')}
              {row('Sparks', builds.map((b) => <span key={b.id} className="text-[11px]">{b.hosts?.hosts.map(shortHost).join(' ') || '—'}</span>), [], 'hosts')}
              {row('Footprint', builds.map((b) => `${b.sparks} Spark${b.sparks > 1 ? 's' : ''}${b.sizeGiB ? ` · ${b.sizeGiB} GiB` : ''}`), others.map((b) => <span key={b.id} />), 'foot')}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  )
}
