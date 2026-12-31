import { useState } from 'react'
import { useGatewayInfo, useSetKeepDays } from '@/api/hooks'
import { KEEP_DAYS } from '@/api/types'
import { CopyButton } from '@/components/copy-button'
import { QueryState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Group, LinkRow, Mono, Row } from './row'

export function Gateway({ phone }: { phone: boolean }) {
  const gateway = useGatewayInfo()
  const keep = useSetKeepDays()
  /** fewer days than now: that deletes some, so it asks first */
  const [fewer, setFewer] = useState<number | null>(null)
  const set = (days: number) => keep.mutate(days, { onSuccess: () => setFewer(null) })
  return (
    <QueryState query={gateway} skeleton={<Skeleton className="h-64" />}>
      {(gw) => {
        const shown = keep.isPending ? keep.variables : gw.keepDays
        return (
          <>
            <Group title="Address" foot="For any program that speaks the OpenAI API.">
              <Row label={<Mono>{gw.baseUrl || '—'}</Mono>} wide>
                {gw.baseUrl && <CopyButton value={gw.baseUrl} />}
              </Row>
            </Group>
            <Group title="Request logs">
              <Row label="Keep them for" hint="Which key called which model, and how long it took" wide>
                <ToggleGroup type="single" variant="outline" size="sm" className="max-md:w-full" value={`${shown}`} disabled={keep.isPending} aria-label="Keep request logs for" onValueChange={(v) => v && (Number(v) < gw.keepDays ? setFewer(Number(v)) : set(Number(v)))}>
                  {KEEP_DAYS.map((d) => (
                    <ToggleGroupItem key={d} value={`${d}`} aria-label={`${d} days`} className="px-3 max-md:h-9 max-md:flex-1">{phone ? `${d} d` : `${d} days`}</ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Row>
              {fewer !== null && (
                <div className="flex flex-wrap items-center justify-end gap-2 bg-level-warn/10 px-4 py-3 md:px-5" role="alert">
                  <p className="min-w-0 flex-1 text-sm max-md:basis-full md:text-[13px]">This deletes the request logs that are older than {fewer} days.</p>
                  <Button variant="ghost" size="sm" className="max-md:h-9" onClick={() => setFewer(null)}>Cancel</Button>
                  <Button variant="outline" size="sm" className="text-destructive max-md:h-9" disabled={keep.isPending} onClick={() => set(fewer)}>Delete and keep {fewer} days</Button>
                </div>
              )}
            </Group>
            <Group title="Elsewhere">
              <LinkRow to="/gateway" label="Endpoint" hint="What is served now, and how to connect a program" />
              <LinkRow to="/keys" label="API keys" hint="Who may use the gateway" />
            </Group>
          </>
        )
      }}
    </QueryState>
  )
}
