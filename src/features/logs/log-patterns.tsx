import { useState } from 'react'
import { useLogPatterns } from '@/api/hooks'
import type { LogQueryInput } from '@/api/types'
import { QueryState } from '@/components/query-state'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Toggle } from '@/components/ui/toggle'
import { formatDateTime, formatNumber, formatRelative } from '@/lib/format'
import { LevelBadge } from './log-table'

const template = (message: string) => message.replace(/\d+(\.\d+)?/g, '<n>')

/** The window's lines grouped by message shape (counted over the whole window, not just the lines listed). */
export function LogPatterns({ input, live, onPick }: { input: LogQueryInput; live: boolean; onPick: (pattern: string) => void }) {
  const patterns = useLogPatterns(input, live)
  const [onlyNew, setOnlyNew] = useState(false)
  return (
    <QueryState query={patterns} skeleton={<Skeleton className="h-72 w-full" />}>
      {(r) => {
        const fresh = r.groups.filter((g) => g.isNew)
        const rows = onlyNew ? fresh : r.groups
        return (
          <Card className="gap-0 py-0">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Grouped by pattern</span>
              <span className="font-mono text-xs text-muted-foreground">
                {formatNumber(r.groups.length)} patterns · {formatNumber(r.total)} lines
              </span>
              <Toggle size="sm" variant="outline" pressed={onlyNew} onPressedChange={setOnlyNew} disabled={r.compareFrom === null} className="ml-auto h-7 text-xs" data-testid="only-new">
                New only <span className="font-mono tabular-nums">{fresh.length}</span>
              </Toggle>
            </div>
            <p className="border-b px-4 py-1.5 text-xs text-muted-foreground">
              {r.compareFrom === null
                ? 'The 24 hours before this window are not stored, so no pattern is marked new.'
                : `New: not seen between ${formatDateTime(r.compareFrom)} and the start of this window.`}
            </p>
            {rows.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">{onlyNew ? 'No new patterns in this window.' : 'No lines match.'}</p>
            ) : (
              <ul className="divide-y">
                {rows.map((g) => (
                  <li key={g.pattern}>
                    <button type="button" data-testid="pattern-row" onClick={() => onPick(g.pattern)} className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-muted/40">
                      <LevelBadge level={g.level} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-sm">{template(g.sample)}</span>
                        <span className="block truncate font-mono text-xs text-muted-foreground">
                          {g.service} · last {formatRelative(g.lastTs, r.to)}
                        </span>
                      </span>
                      {g.isNew && (
                        <Badge variant="outline" className="border-brand/50 text-brand" data-testid="pattern-new">
                          new
                        </Badge>
                      )}
                      <span className="w-14 text-right font-mono text-sm text-muted-foreground tabular-nums">{formatNumber(g.count)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )
      }}
    </QueryState>
  )
}
