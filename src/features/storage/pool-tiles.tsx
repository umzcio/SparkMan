import { CircleCheck, HardDrive, Plug, ShieldCheck, TriangleAlert } from 'lucide-react'
import type { StorageHost, StoragePool } from '@/api/types'
import { StatTile } from '@/components/stat-tile'
import { Progress } from '@/components/ui/progress'
import { formatBytes, formatNumber, formatPercent } from '@/lib/format'
import { stagger } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { poolOk, poolWord, scanText } from './format'

export function PoolTiles({ pool: p, host: h, fullPct, now }: { pool: StoragePool; host: StorageHost; fullPct: number; now: number }) {
  const ok = poolOk(p)
  const total = (p.usedBytes ?? 0) + (p.freeBytes ?? 0)
  const used = p.usedBytes !== null && total > 0 ? (100 * p.usedBytes) / total : null
  const scan = scanText(p.scan, now)
  const answers = h.reachable && h.nfs?.ok !== false
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatTile
        className="enter-fade-up max-lg:col-span-2" style={stagger(0)} testId="pool-state" label={`Pool ${p.name}`} icon={ok ? CircleCheck : TriangleAlert} tone={ok ? 'default' : 'error'} value={poolWord(p)}
        hint={<>{p.dataErrors > 0 && <span className="text-level-error">{formatNumber(p.dataErrors)} files or blocks lost. </span>}{p.problem ?? p.layout}</>}
      />
      <StatTile
        className="enter-fade-up max-lg:col-span-2" style={stagger(1)} testId="pool-space" label="Free space" icon={HardDrive} tone={used !== null && used >= fullPct ? 'warn' : 'default'} value={formatBytes(p.freeBytes)}
        hint={used !== null && (
          <span className="flex flex-col gap-1.5">
            <Progress value={used} aria-label="Space used" className={cn('mt-1 h-1.5', used >= fullPct ? '[&>[data-slot=progress-indicator]]:bg-level-warn' : '[&>[data-slot=progress-indicator]]:bg-brand')} />
            {formatBytes(p.usedBytes)} of {formatBytes(total)} used ({formatPercent(used)})
          </span>
        )}
      />
      <StatTile className="enter-fade-up" style={stagger(2)} testId="pool-scan" label={scan.label} icon={ShieldCheck} tone={scan.tone} value={scan.value} hint={scan.hint} />
      <StatTile
        className="enter-fade-up" style={stagger(3)} testId="pool-reach" label="From this host" icon={Plug} tone={answers ? 'default' : 'error'} value={answers ? 'Reachable' : 'No answer'}
        hint={[
          h.nfs && (h.nfs.ok ? `NFS answers in ${h.nfs.ms! < 1 ? 'under 1 ms' : `${Math.round(h.nfs.ms!)} ms`}` : `NFS: ${h.nfs.error}`),
          h.reachable ? 'SSH works' : 'SSH doesn’t work',
        ].filter(Boolean).join(', ')}
      />
    </div>
  )
}
