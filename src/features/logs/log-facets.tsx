import { Minus } from 'lucide-react'
import { useState } from 'react'
import { useLogFacets } from '@/api/hooks'
import type { LogFacetKey, LogQueryInput } from '@/api/types'
import { Skeleton } from '@/components/ui/skeleton'
import { formatCompact } from '@/lib/format'
import { logFilterState, parseLogQuery, toggleLogFilter } from '@/lib/log-query'
import { cn } from '@/lib/utils'

const GROUPS: { key: LogFacetKey; label: string }[] = [
  { key: 'level', label: 'Level' },
  { key: 'host', label: 'Host' },
  { key: 'service', label: 'Service' },
  { key: 'source', label: 'Source' },
]
const LEVEL_DOT: Record<string, string> = { error: 'bg-level-error', warn: 'bg-level-warn', info: 'bg-level-info', debug: 'bg-level-debug' }
const SHOWN = 6

/**
 * Line counts per level, host, service and source for the current search. Click a value to show only it (click
 * again to undo); Shift- or Alt-click, or the minus button, to hide it.
 */
export function LogFacets({ input, live, query, onQuery }: { input: LogQueryInput; live: boolean; query: string; onQuery: (q: string) => void }) {
  const facets = useLogFacets(input, live)
  const [open, setOpen] = useState<Partial<Record<LogFacetKey, boolean>>>({})
  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="log-facets">
      {GROUPS.map(({ key, label }) => {
        const counted = facets.data?.facets[key] ?? []
        // values the search names always show, even past the top few or with no lines
        const named = parseLogQuery(query)
          .filters.filter((f) => f.key === key && !counted.some((v) => v.value.toLowerCase() === f.value.toLowerCase()))
          .map((f) => ({ value: f.value, count: 0 }))
        const values = [...counted, ...named]
        const max = Math.max(1, ...values.map((v) => v.count))
        const shown = open[key] ? values : values.filter((v, i) => i < SHOWN || logFilterState(query, key, v.value) !== null)
        return (
          <section key={key} aria-label={`${label} filter`}>
            <h3 className="mb-1 px-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">{label}</h3>
            {facets.isPending ? (
              <Skeleton className="mx-2 h-16" />
            ) : values.length === 0 ? (
              <p className="px-2 text-xs text-muted-foreground">No lines</p>
            ) : (
              <ul>
                {shown.map((v) => {
                  const state = logFilterState(query, key, v.value)
                  return (
                    <li key={v.value} className="group relative flex items-center">
                      <button
                        type="button"
                        data-testid="facet-value"
                        aria-pressed={state === 'include'}
                        title={`Show only ${key}:${v.value} (Shift-click to hide it)`}
                        onClick={(e) => onQuery(toggleLogFilter(query, key, v.value, e.shiftKey || e.altKey))}
                        className={cn(
                          'relative flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md px-2 py-1 text-left pointer-coarse:py-2 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50',
                          state === 'include' && 'bg-brand/10 text-foreground',
                        )}
                      >
                        {/* the share of lines, behind the text */}
                        <span className="absolute inset-y-1 left-0 rounded-r-sm bg-muted/70" style={{ width: `${(v.count / max) * 100}%` }} aria-hidden />
                        {key === 'level' && <span className={cn('relative size-2 shrink-0 rounded-[2px]', LEVEL_DOT[v.value])} aria-hidden />}
                        <span className={cn('relative min-w-0 flex-1 truncate font-mono text-xs', state === 'exclude' && 'text-muted-foreground line-through')}>{v.value}</span>
                        <span className="relative font-mono text-xs text-muted-foreground tabular-nums group-hover:opacity-0 pointer-coarse:mr-7 pointer-coarse:group-hover:opacity-100">{formatCompact(v.count)}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={state === 'exclude' ? `Stop hiding ${key}:${v.value}` : `Hide ${key}:${v.value}`}
                        onClick={() => onQuery(toggleLogFilter(query, key, v.value, true))}
                        className="absolute right-1 hidden size-5 place-items-center rounded text-muted-foreground group-hover:grid hover:bg-background hover:text-foreground focus-visible:grid pointer-coarse:grid pointer-coarse:size-7"
                      >
                        <Minus className="size-3" />
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
            {values.length > shown.length || open[key] ? (
              <button type="button" className="mt-0.5 px-2 text-xs text-muted-foreground hover:text-foreground" onClick={() => setOpen((o) => ({ ...o, [key]: !o[key] }))}>
                {open[key] ? 'Fewer' : `${values.length - shown.length} more`}
              </button>
            ) : null}
          </section>
        )
      })}
      {facets.data && (
        <p className="px-2 text-xs text-muted-foreground">
          Counts cover stored lines (the last 7 days). <span className="pointer-coarse:hidden">Shift-click hides a value.</span>
          <span className="hidden pointer-coarse:inline">The minus button hides a value.</span>
        </p>
      )}
    </div>
  )
}
