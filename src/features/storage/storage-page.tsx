import { useStorage } from '@/api/hooks'
import type { StorageHost } from '@/api/types'
import { PageBody, PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { StatusLine } from '@/components/status-line'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useStorageStatus } from '@/features/status/page-status'
import { formatRelative } from '@/lib/format'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { DrivesTable } from './drives-table'
import { PoolTiles } from './pool-tiles'

export function StoragePage() {
  const status = useStorageStatus()
  const storage = useStorage()
  const now = useNow(5000)
  return (
    <>
      <PageHeader fleetData="storage" crumbs={[{ label: 'Fleet', to: '/' }, { label: 'Storage' }]} title="Storage" description={<StatusLine items={status} />} />
      <PageBody>
        <QueryState query={storage} skeleton={<Skeleton className="h-64 w-full" />}>
          {(s) => (
            <>
              {s.hosts.length === 0 && (
                <Card>
                  <CardContent className="text-sm text-muted-foreground">
                    No storage configured. Add a <code className="font-mono">storage</code> list to the site config (see deploy/fleet.example.json).
                  </CardContent>
                </Card>
              )}
              {s.hosts.map((h) => <HostSection key={h.id} host={h} fullPct={s.fullPct} now={now} />)}
            </>
          )}
        </QueryState>
      </PageBody>
    </>
  )
}

export function HostSection({ host: h, fullPct, now }: { host: StorageHost; fullPct: number; now: number }) {
  const waiting = !h.everReached && !h.reachable
  const answers = h.reachable && h.nfs?.ok !== false
  return (
    <section className="flex flex-col gap-4" aria-label={h.name} data-testid={`storage-${h.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-medium">{h.name}</h2>
        <span className="inline-flex items-center gap-1.5 text-xs" data-testid="storage-host-state">
          <span className={cn('size-1.5 rounded-full', answers ? 'bg-brand' : waiting ? 'bg-muted-foreground/60' : 'bg-level-error motion-safe:animate-pulse')} aria-hidden />
          {answers ? 'Answering' : waiting ? 'Waiting for first contact' : h.reachable ? 'NFS not answering' : 'Not answering'}
          {h.readAt !== null && <span className="text-muted-foreground">· read {formatRelative(h.readAt, now)}</span>}
        </span>
      </div>
      {waiting ? (
        <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          Not reached yet{h.error && `: ${h.error}`}. SparkMan tries every 30 s and starts watching it, alerts included, on its first answer.
        </p>
      ) : (
        h.error && (
          <p className="rounded-md bg-level-error/10 px-3 py-2 text-xs text-level-error">
            {h.error}{h.readAt !== null && `. Below is what it said ${formatRelative(h.readAt, now)}.`}
          </p>
        )
      )}
      {h.pools.map((p) => (
        <div key={p.name} className="flex flex-col gap-4" data-testid={`pool-${p.name}`}>
          <PoolTiles pool={p} host={h} fullPct={fullPct} now={now} />
          {p.drives.length > 0 && <DrivesTable pool={p} healthError={h.healthError} now={now} />}
        </div>
      ))}
    </section>
  )
}
