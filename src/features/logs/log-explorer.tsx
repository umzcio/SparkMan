import { useState } from 'react'
import { useIncidents, useLogs } from '@/api/hooks'
import type { Incident, LogLine, LogQueryInput as QueryInput, TimeRange } from '@/api/types'
import { IncidentSheet } from '@/features/alerts/incident-sheet'
import { LiveBadge } from '@/components/live-badge'
import { EmptyState, QueryState } from '@/components/query-state'
import { TimeRangeToggle } from '@/components/time-range-toggle'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { formatClock, formatDateTime } from '@/lib/format'
import { LogDetailSheet } from './log-detail-sheet'
import { LogHistogram } from './log-histogram'
import { LogPatterns } from './log-patterns'
import { LogQueryInput } from './log-query-input'
import { LogTable } from './log-table'

export interface LogExplorerState {
  query: string
  range: TimeRange
  live: boolean
  view: 'list' | 'visualize'
  around?: number
  /** an incident id: show its time window instead of the range */
  incident?: string
}

/** an incident's window starts this long before it, to show what led up to it */
const INCIDENT_LEAD_MS = 5 * 60_000
/** and, once resolved, runs this long after it */
const INCIDENT_TAIL_MS = 2 * 60_000

export const LOG_RANGES: TimeRange[] = ['15m', '1h', '24h', '7d']

export function LogExplorer({ state, onChange, lockedQuery, compact = false }: { state: LogExplorerState; onChange: (patch: Partial<LogExplorerState>) => void; lockedQuery?: string; compact?: boolean }) {
  const incidents = useIncidents()
  const incident = state.incident !== undefined ? (incidents.data?.find((i) => i.id === state.incident) ?? null) : null
  // an ongoing incident's window runs to now, so it can stay live; a resolved one is fixed
  const window = incident ? { from: incident.startedAt - INCIDENT_LEAD_MS, ...(incident.resolvedAt !== null ? { to: incident.resolvedAt + INCIDENT_TAIL_MS } : {}) } : undefined
  const input: QueryInput = { query: [lockedQuery, state.query].filter(Boolean).join(' '), range: state.range, around: state.around, window, limit: 200 }
  const canLive = state.around === undefined && incident?.resolvedAt == null
  const logs = useLogs(input, state.live && canLive)
  const [selected, setSelected] = useState<LogLine | null>(null)
  const [details, setDetails] = useState<Incident | null>(null)
  const pickIncident = (i: Incident) => onChange({ incident: i.id, around: undefined, ...(lockedQuery ? {} : { query: i.nodeId ? `host:${i.nodeId}` : '' }) })
  const lines = logs.data?.lines ?? []
  const index = selected ? lines.findIndex((l) => l.id === selected.id) : -1

  const step = (dir: 1 | -1) => {
    const next = index === -1 ? undefined : lines[index + dir]
    if (next) setSelected(next)
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <LogQueryInput value={state.query} prefix={lockedQuery} onSubmit={(query) => onChange({ query, around: undefined })} />
        <TimeRangeToggle value={state.around === undefined && state.incident === undefined ? state.range : null} ranges={LOG_RANGES} onChange={(range) => onChange({ range, around: undefined, incident: undefined })} />
        <ToggleGroup type="single" variant="outline" size="sm" value={state.view} onValueChange={(v) => v && onChange({ view: v as LogExplorerState['view'] })} aria-label="View">
          <ToggleGroupItem value="list" className="px-3">List</ToggleGroupItem>
          <ToggleGroupItem value="visualize" className="px-3">Visualize</ToggleGroupItem>
        </ToggleGroup>
        <LiveBadge live={state.live && canLive} onToggle={() => onChange({ live: !state.live })} />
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
      <QueryState query={logs} skeleton={<Skeleton className="h-72 w-full" />}>
        {(result) => (
          <>
            <LogHistogram result={result} range={state.range} around={state.around} windowed={incident !== null} incidents={incidents.data ?? []} onPickIncident={pickIncident} compact={compact} />
            {result.lines.length === 0 ? (
              <EmptyState title="No log lines match" description="Widen the time range or remove a filter." />
            ) : state.view === 'list' ? (
              <LogTable lines={result.lines} selectedId={selected?.id ?? null} onSelect={setSelected} />
            ) : (
              <LogPatterns lines={result.lines} onPick={(pattern) => onChange({ query: `pattern:${pattern}`, view: 'list' })} />
            )}
            {result.truncated && <p className="text-xs text-muted-foreground">Search stopped after scanning the most recent ~28 hours of lines; narrow the range to go further back.</p>}
          </>
        )}
      </QueryState>
      <LogDetailSheet
        line={selected}
        index={index}
        total={lines.length}
        onClose={() => setSelected(null)}
        onStep={step}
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
    </div>
  )
}
