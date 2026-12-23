import type { StorageDrive, StoragePool } from '@/api/types'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatRelative, formatTemp } from '@/lib/format'
import { stagger } from '@/lib/motion'
import { useTempUnit } from '@/lib/use-temp-unit'
import { cn } from '@/lib/utils'
import { driveOk, driveWord, errorsText, healthNotes, poweredText } from './format'

const DASH = <span className="text-muted-foreground">—</span>

/** Each drive as its pool sees it, and what it says about itself. */
export function DrivesTable({ pool, healthError, now }: { pool: StoragePool; healthError: string | null; now: number }) {
  const readAt = Math.max(...pool.drives.map((d) => d.health?.readAt ?? 0))
  return (
    <Card className="gap-0 py-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Drive</TableHead>
            <TableHead>Group</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Errors</TableHead>
            <TableHead className="text-right">Temperature</TableHead>
            <TableHead>SMART</TableHead>
            <TableHead className="text-right">Powered on</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pool.drives.map((d, i) => <DriveRow key={`${d.role} ${d.group} ${d.id}`} d={d} index={i} />)}
        </TableBody>
      </Table>
      <p className="border-t px-4 py-2 text-xs text-muted-foreground">
        {healthError ? <span className="text-level-warn">Temperatures and SMART can’t be read: {healthError}</span> : readAt > 0 ? `Temperatures and SMART read ${formatRelative(readAt, now)}; SparkMan reads them every 10 minutes.` : 'Reading temperatures and SMART…'}
      </p>
    </Card>
  )
}

function DriveRow({ d, index }: { d: StorageDrive; index: number }) {
  const [unit] = useTempUnit()
  const h = d.health
  const errors = errorsText(d.errors)
  const notes = h ? healthNotes(h) : []
  return (
    <TableRow data-testid="drive-row" style={stagger(index)} className="enter-fade-up">
      <TableCell>
        <div>
          <div className="font-medium">{d.model}</div>
          {d.serial && <div className="font-mono text-xs text-muted-foreground">{d.serial}</div>}
        </div>
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          {d.group && <span className="font-mono text-xs">{d.group}</span>}
          {d.role !== 'data' && <Badge variant="outline">{d.role}</Badge>}
        </div>
      </TableCell>
      <TableCell>
        <span className={cn('inline-flex items-center gap-1.5', !driveOk(d) && 'text-level-error')} title={d.reason ?? undefined}>
          <span className={cn('size-1.5 rounded-full', driveOk(d) ? 'bg-brand' : 'bg-level-error')} aria-hidden />
          {driveWord(d.state)}
          {d.reason && <span className="text-xs">({d.reason})</span>}
        </span>
      </TableCell>
      <TableCell data-testid="drive-errors"><span className={cn('font-mono text-xs', errors ? 'text-level-warn' : 'text-muted-foreground')}>{errors || '0'}</span></TableCell>
      <TableCell className="text-right">
        {h?.tempC == null ? DASH : (
          <span className={cn('font-mono tabular-nums', d.hot && 'text-level-warn')} title={h.maxTempC === null ? undefined : `It may run at up to ${formatTemp(h.maxTempC, unit)}`}>{formatTemp(h.tempC, unit)}</span>
        )}
      </TableCell>
      <TableCell data-testid="drive-health">
        {!h || h.passed === null ? DASH : (
          <div className="max-md:text-right">
            <span className={cn(!h.passed && 'font-medium text-level-error')}>{h.passed ? 'Passed' : 'Failed'}</span>
            {notes.map((n) => <span key={n.text} title={n.title} className={cn('text-xs', n.bad ? 'text-level-warn' : 'text-muted-foreground')}>{` · ${n.text}`}</span>)}
          </div>
        )}
      </TableCell>
      <TableCell className="text-right text-xs whitespace-nowrap">{h?.poweredOnHours == null ? DASH : poweredText(h.poweredOnHours)}</TableCell>
    </TableRow>
  )
}
