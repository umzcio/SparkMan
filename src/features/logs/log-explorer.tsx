import { ChartColumn, List, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useClient } from '@/api/client'
import { useIncidents, useLogFields, useLogs } from '@/api/hooks'
import type { Incident, LogLine, LogQueryInput as QueryInput, TimeRange } from '@/api/types'
import { LiveBadge } from '@/components/live-badge'
import { EmptyState, QueryState } from '@/components/query-state'
import { TimeRangeToggle } from '@/components/time-range-toggle'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { IncidentSheet } from '@/features/alerts/incident-sheet'
import { formatClock, formatDateTime, formatNumber } from '@/lib/format'
import { useIsMobile } from '@/hooks/use-mobile'
import { toggleLogFilter } from '@/lib/log-query'
import { useCoarsePointer } from '@/lib/use-coarse-pointer'
import { LogDetailSheet } from './log-detail-sheet'
import { LogFacets } from './log-facets'
import { LogHistogram } from './log-histogram'
import { LogPatterns } from './log-patterns'
import { LogQueryInput } from './log-query-input'
import { SavedSearches } from './log-saved'
import { LogTable } from './log-table'
import { LogWindowPicker } from './log-window-picker'

export interface LogExplorerState {
  query: string
  range: TimeRange
  live: boolean
  view: 'list' | 'visualize'
  around?: number
  /** an incident id: show its time window instead of the range */
  incident?: string
  /** a picked or dragged span, instead of the range */
  window?: { from: number; to: number }
}

/** an incident's window starts this long before it, to show what led up to it */
const INCIDENT_LEAD_MS = 5 * 60_000
/** and, once resolved, runs this long after it */
const INCIDENT_TAIL_MS = 2 * 60_000

export const LOG_RANGES: TimeRange[] = ['15m', '1h', '24h', '7d']

export function LogExplorer({ state, onChange, lockedQuery, compact = false }: { state: LogExplorerState; onChange: (patch: Partial<LogExplorerState>) => void; lockedQuery?: string; compact?: boolean }) {
  const client = useClient()
  const mobile = useIsMobile()
  // on touch screens a row's fields open the line like the rest of the row; the detail pane has the filter buttons
  const coarse = useCoarsePointer()
  const incidents = useIncidents()
  const fields = useLogFields()
  const incident = state.incident !== undefined ? (incidents.data?.find((i) => i.id === state.incident) ?? null) : null
  // an ongoing incident's window runs to now, so it can stay live; a resolved one is fixed
  const window = incident
    ? { from: incident.startedAt - INCIDENT_LEAD_MS, ...(incident.resolvedAt !== null ? { to: incident.resolvedAt + INCIDENT_TAIL_MS } : {}) }
    : state.incident === undefined
      ? state.window
      : undefined
  const input: QueryInput = { query: [lockedQuery, state.query].filter(Boolean).join(' '), range: state.range, around: state.around, window, limit: 200 }
  const canLive = state.around === undefined && (incident ? incident.resolvedAt === null : state.window === undefined || state.incident !== undefined)
  const live = state.live && canLive
  const logs = useLogs(input, live)
  const [selected, setSelected] = useState<LogLine | null>(null)
  const [details, setDetails] = useState<Incident | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)

  // older pages, kept only while the search they continue is unchanged
  const key = JSON.stringify(input)
  const [older, setOlder] = useState<{ key: string; lines: LogLine[]; more: boolean }>({ key: '', lines: [], more: false })
  const [loadingOlder, setLoadingOlder] = useState(false)
  const firstPage = logs.data?.lines ?? []
  const firstIds = new Set(firstPage.map((l) => l.id))
  const olderLines = older.key === key ? older.lines.filter((l) => !firstIds.has(l.id)) : []
  const lines = [...firstPage, ...olderLines]
  const more = older.key === key && older.lines.length ? older.more : (logs.data?.truncated ?? false)
  const index = selected ? lines.findIndex((l) => l.id === selected.id) : -1

  const loadOlder = async () => {
    const last = lines.at(-1)
    if (!last) return
    setLoadingOlder(true)
    // new lines arriving on top while paging back would leave a gap between the pages
    if (state.live) onChange({ live: false })
    try {
      const r = await client.queryLogs({ ...input, before: { ts: last.ts, id: last.id } })
      setOlder({ key, lines: [...olderLines, ...r.lines], more: r.truncated })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setLoadingOlder(false)
    }
  }

  const step = (dir: 1 | -1) => {
    const next = index === -1 ? undefined : lines[index + dir]
    if (next) setSelected(next)
  }
  const pickIncident = (i: Incident) => onChange({ incident: i.id, window: undefined, around: undefined, ...(lockedQuery ? {} : { query: i.nodeId ? `host:${i.nodeId}` : '' }) })
  const setQuery = (query: string) => onChange({ query })
  const filter = (k: string, v: string, negate: boolean) => setQuery(toggleLogFilter(state.query, k, v, negate))
  const zoom = (w: { from: number; to: number }) => onChange({ window: { from: Math.round(w.from), to: Math.round(w.to) }, incident: undefined, around: undefined })
  const plainRange = state.around === undefined && state.incident === undefined && state.window === undefined
  const shown = logs.data ? { from: logs.data.from, to: logs.data.to } : { from: Date.now() - 3_600_000, to: Date.now() }
  const facets = <LogFacets input={input} live={live} query={state.query} onQuery={setQuery} />

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <LogQueryInput value={state.query} prefix={lockedQuery} fields={fields.data} onSubmit={(query) => onChange({ query, around: undefined })} />
        {mobile ? (
          // phones: search on its own row, every other control on one row below it
          <div className="flex w-full items-center gap-2" data-testid="log-toolbar-compact">
            <Select value={plainRange ? state.range : 'window'} onValueChange={(v) => v !== 'window' && onChange({ range: v as TimeRange, around: undefined, incident: undefined, window: undefined })}>
              <SelectTrigger size="sm" className="w-[5.5rem] font-mono text-xs" aria-label="Time range">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LOG_RANGES.map((r) => (
                  <SelectItem key={r} value={r} className="font-mono text-xs">
                    {r}
                  </SelectItem>
                ))}
                {!plainRange && (
                  <SelectItem value="window" disabled className="text-xs">
                    {state.around !== undefined ? 'around' : state.incident !== undefined ? 'incident' : 'custom'}
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
            <LogWindowPicker compact from={shown.from} to={shown.to} active={state.window !== undefined && state.incident === undefined} onApply={zoom} />
            <ToggleGroup type="single" variant="outline" size="sm" value={state.view} onValueChange={(v) => v && onChange({ view: v as LogExplorerState['view'] })} aria-label="View">
              <ToggleGroupItem value="list" aria-label="List" className="px-2">
                <List />
              </ToggleGroupItem>
              <ToggleGroupItem value="visualize" aria-label="Visualize" className="px-2">
                <ChartColumn />
              </ToggleGroupItem>
            </ToggleGroup>
            <LiveBadge live={live} onToggle={() => onChange({ live: !state.live })} />
            <div className="ml-auto flex items-center gap-2">
              <SavedSearches compact query={state.query} range={state.range} onApply={(s) => onChange({ query: s.query, range: s.range, around: undefined, incident: undefined, window: undefined })} />
              {!compact && (
                <Button size="icon-sm" variant="outline" aria-label="Filters" onClick={() => setFiltersOpen(true)}>
                  <SlidersHorizontal />
                </Button>
              )}
            </div>
          </div>
        ) : (
          <>
            <SavedSearches query={state.query} range={state.range} onApply={(s) => onChange({ query: s.query, range: s.range, around: undefined, incident: undefined, window: undefined })} />
            <TimeRangeToggle value={plainRange ? state.range : null} ranges={LOG_RANGES} onChange={(range) => onChange({ range, around: undefined, incident: undefined, window: undefined })} />
            <LogWindowPicker from={shown.from} to={shown.to} active={state.window !== undefined && state.incident === undefined} onApply={zoom} />
            <ToggleGroup type="single" variant="outline" size="sm" value={state.view} onValueChange={(v) => v && onChange({ view: v as LogExplorerState['view'] })} aria-label="View">
              <ToggleGroupItem value="list" className="px-3">List</ToggleGroupItem>
              <ToggleGroupItem value="visualize" className="px-3">Visualize</ToggleGroupItem>
            </ToggleGroup>
            <LiveBadge live={live} onToggle={() => onChange({ live: !state.live })} />
            {!compact && (
              <Button size="sm" variant="outline" className="lg:hidden" onClick={() => setFiltersOpen(true)}>
                <SlidersHorizontal />
                Filters
              </Button>
            )}
          </>
        )}
      </div>
      {state.around !== undefined && (
        <div className="flex items-center gap-2 text-sm">
          <Badge variant="secondary" data-testid="around-badge">
            Lines around {formatDateTime(state.around)}
          </Badge>
          <Button size="sm" variant="ghost" onClick={() => onChange({ around: undefined })}>
            Clear
          </Button>
        </div>
      )}
      {state.incident !== undefined && state.around === undefined && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant="secondary" className="gap-1.5" data-testid="incident-badge">
            <span className={incident?.severity === 'critical' ? 'size-1.5 rounded-full bg-level-error' : 'size-1.5 rounded-full bg-level-warn'} aria-hidden />
            {incident
              ? `${incident.title} · ${formatDateTime(incident.startedAt)} – ${incident.resolvedAt !== null ? formatClock(incident.resolvedAt, false) : 'now'}`
              : incidents.isPending
                ? 'Loading incident…'
                : 'Incident not found'}
          </Badge>
          {incident && (
            <Button size="sm" variant="ghost" onClick={() => setDetails(incident)}>
              Details
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => onChange({ incident: undefined })}>
            Clear
          </Button>
        </div>
      )}
      {state.window !== undefined && state.incident === undefined && state.around === undefined && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant="secondary" data-testid="window-badge">
            {formatDateTime(state.window.from)} – {formatDateTime(state.window.to)}
          </Badge>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const w = state.window!
              const half = (w.to - w.from) / 2
              zoom({ from: w.from - half, to: Math.min(Date.now(), w.to + half) })
            }}
          >
            Zoom out
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onChange({ window: undefined })}>
            Clear
          </Button>
        </div>
      )}
      <div className={compact ? 'flex flex-col gap-4' : 'grid gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]'}>
        {!compact && <aside className="hidden lg:block">{facets}</aside>}
        <div className="flex min-w-0 flex-col gap-4">
          <QueryState query={logs} skeleton={<Skeleton className="h-72 w-full" />}>
            {(result) => (
              <>
                <LogHistogram
                  result={result}
                  range={state.range}
                  around={state.around}
                  windowed={!plainRange && state.around === undefined}
                  incidents={incidents.data ?? []}
                  onPickIncident={pickIncident}
                  query={state.query}
                  onQuery={setQuery}
                  onZoom={state.around === undefined ? zoom : undefined}
                  compact={compact}
                />
                {result.archive && (
                  <p className="text-xs text-muted-foreground" data-testid="archive-note">
                    {result.archive.files > 0 && `Read ${formatNumber(result.archive.files)} archive files for ${formatDateTime(result.archive.from)} – ${formatDateTime(result.archive.to)}. `}
                    {result.archive.skipped && `Archive: ${result.archive.skipped}.`}
                  </p>
                )}
                {state.view === 'visualize' ? (
                  <LogPatterns input={input} live={live} onPick={(pattern) => onChange({ query: `pattern:${pattern}`, view: 'list' })} />
                ) : lines.length === 0 ? (
                  <EmptyState title="No log lines match" description="Widen the time range or remove a filter." />
                ) : (
                  <>
                    <LogTable lines={lines} selectedId={selected?.id ?? null} onSelect={setSelected} onFilter={coarse ? undefined : filter} />
                    {more && (
                      <Button variant="outline" size="sm" className="self-center" onClick={() => void loadOlder()} disabled={loadingOlder} data-testid="load-older">
                        {loadingOlder ? 'Loading…' : `Load ${input.limit} older lines`}
                      </Button>
                    )}
                    {olderLines.length > 0 && <p className="self-center text-xs text-muted-foreground">{formatNumber(lines.length)} lines shown · Live pauses while paging back</p>}
                  </>
                )}
              </>
            )}
          </QueryState>
        </div>
      </div>
      <LogDetailSheet
        line={selected}
        index={index}
        total={lines.length}
        onClose={() => setSelected(null)}
        onStep={step}
        onFilter={filter}
        onLinesAround={(l) => {
          setSelected(null)
          onChange({ around: l.ts, query: `host:${l.host}`, incident: undefined })
        }}
        onSamePattern={(l) => {
          setSelected(null)
          onChange({ query: `pattern:${l.pattern}`, around: undefined })
        }}
      />
      <IncidentSheet incident={details} onClose={() => setDetails(null)} />
      {!compact && (
        <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
          <SheetContent side="left" className="w-80 overflow-y-auto">
            <SheetHeader>
              <SheetTitle>Filters</SheetTitle>
              <SheetDescription>Line counts for this search. Tap a value to show only it.</SheetDescription>
            </SheetHeader>
            <div className="px-2 pb-4">{filtersOpen && facets}</div>
          </SheetContent>
        </Sheet>
      )}
    </div>
  )
}
