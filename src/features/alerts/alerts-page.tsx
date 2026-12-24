import { useState } from 'react'
import { useAlertRules, useIncidents, useSetRuleEnabled } from '@/api/hooks'
import { PageBody, PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatDuration, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'
import { ExplainButton } from './explain'
import { IncidentSheet } from './incident-sheet'
import { LimitsDialog } from './limits-dialog'
import { listedIncidents } from './listed-incidents'
import { ChangedFrom, RuleCondition } from './rule-condition'
import { stagger } from '@/lib/motion'
import { StatusLine } from '@/components/status-line'
import { useAlertsStatus } from '@/features/status/page-status'

export function AlertsPage({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const status = useAlertsStatus()
  const incidents = useIncidents()
  const rules = useAlertRules()
  const setRule = useSetRuleEnabled()
  const [editId, setEditId] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const now = Date.now()
  const open = incidents.data?.find((i) => i.id === openId) ?? null
  const editing = rules.data?.find((r) => r.id === editId)
  const listed = listedIncidents(incidents.data ?? [], all)

  return (
    <>
      <PageHeader fleetData="alerts" crumbs={[{ label: 'SparkMan', to: '/' }, { label: 'Alerts' }]} title="Alerts" description={<StatusLine items={status} />} />
      <PageBody>
        <Card className="gap-0 py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-sm">Incidents</CardTitle>
          </CardHeader>
          <QueryState query={incidents}>
            {(list) => (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Severity</TableHead>
                      <TableHead>Incident</TableHead>
                      <TableHead>Node</TableHead>
                      <TableHead>Started</TableHead>
                      <TableHead>Duration</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>
                        <span className="sr-only">Explain</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {listed.map((i, idx) => (
                      <TableRow
                        key={i.id}
                        data-testid="incident-row"
                        style={stagger(idx)}
                        className="enter-fade-up cursor-pointer focus-visible:bg-muted/60 focus-visible:outline-none"
                        tabIndex={0}
                        role="button"
                        aria-label={`Open incident: ${i.title}`}
                        onClick={() => onOpen(i.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            onOpen(i.id)
                          }
                        }}
                      >
                        <TableCell>
                          <Badge variant="outline" className={i.severity === 'critical' ? 'text-level-error' : 'text-level-warn'}>
                            {i.severity}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-medium">{i.title}</TableCell>
                        <TableCell className="font-mono text-xs">{i.nodeId ?? '—'}</TableCell>
                        <TableCell className="text-muted-foreground">{formatRelative(i.startedAt, now)}</TableCell>
                        <TableCell className="font-mono tabular-nums">{formatDuration((i.resolvedAt ?? now) - i.startedAt)}</TableCell>
                        <TableCell>
                          <span className={cn('text-sm font-medium', i.status === 'ongoing' ? 'text-level-warn' : 'text-muted-foreground')}>{i.status}</span>
                        </TableCell>
                        <TableCell className="py-1 text-right">
                          <ExplainButton incident={i} variant="ghost" size="sm" className="text-muted-foreground" />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {list.length > listed.length && (
                  <Button variant="ghost" className="w-full rounded-none border-t text-muted-foreground" onClick={() => setAll(true)}>
                    Show all {list.length}
                  </Button>
                )}
              </>
            )}
          </QueryState>
        </Card>

        <Card className="gap-0 py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-sm">Rules</CardTitle>
            <CardDescription>Checked against telemetry every 2 s, kernel logs as they arrive, the fans every second, the switches every 15 s and the storage hosts every 30 s.</CardDescription>
          </CardHeader>
          <QueryState query={rules}>
            {(list) => (
              <Table>
                <TableBody>
                  {list.map((r) => (
                    <TableRow key={r.id} data-testid="rule-row">
                      <TableCell className="font-medium">{r.name}</TableCell>
                      <TableCell className="font-mono text-xs whitespace-normal text-muted-foreground" data-testid="rule-condition">
                        <span>
                          <RuleCondition rule={r} />
                        </span>
                        <span className="block empty:hidden">
                          <ChangedFrom rule={r} />
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={r.severity === 'critical' ? 'text-level-error' : 'text-level-warn'}>
                          {r.severity}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-3">
                          {r.limits.length > 0 && (
                            <Button size="sm" variant="ghost" onClick={() => setEditId(r.id)} aria-label={`Edit the limits of ${r.name}`}>
                              Edit
                            </Button>
                          )}
                          <Switch checked={r.enabled} onCheckedChange={(enabled) => setRule.mutate({ id: r.id, enabled })} aria-label={`Enable ${r.name}`} />
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </QueryState>
        </Card>
      </PageBody>
      <IncidentSheet incident={open} onClose={() => onOpen(null)} />
      {editing && <LimitsDialog key={editing.id} rule={editing} onClose={() => setEditId(null)} />}
    </>
  )
}
