import { Link } from '@tanstack/react-router'
import { Square } from 'lucide-react'
import { useState } from 'react'
import { useDeployments, useStopDeployment } from '@/api/hooks'
import type { Deployment } from '@/api/types'
import { LiveBadge } from '@/components/live-badge'
import { NodesChain } from '@/components/nodes-chain'
import { PageBody, PageHeader } from '@/components/page-header'
import { EmptyState, QueryState } from '@/components/query-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatCompact, formatNumber, formatPercent } from '@/lib/format'
import { DeploymentStatusText } from './deployment-status'
import { LaunchersCard } from './launchers'
import { stagger } from '@/lib/motion'
import { StatusLine } from '@/components/status-line'
import { useDeploymentsStatus } from '@/features/status/page-status'

export function DeploymentsPage() {
  const status = useDeploymentsStatus()
  const deployments = useDeployments()
  const stop = useStopDeployment()
  const [stopping, setStopping] = useState<Deployment | null>(null)

  return (
    <>
      <PageHeader fleetData="deployments"
        crumbs={[{ label: 'AI Gateway', to: '/gateway' }, { label: 'Deployments' }]}
        title="Deployments"
        description={<StatusLine items={status} />}
        actions={<LiveBadge live />}
      />
      <PageBody>
        <QueryState
          query={deployments}
          isEmpty={(list) => list.length === 0}
          empty={
            <EmptyState
              title="No deployments"
              description="Use Add launcher under Launchers to put a model on the fleet, then start it. Servers already running on a node show up here on their own."
            />
          }
        >
          {(list) => (
            <Card className="py-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Model</TableHead>
                    <TableHead>Engine</TableHead>
                    <TableHead>Nodes</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right" title="Requests the engine is working on, and those waiting for room">
                      Queue
                    </TableHead>
                    <TableHead className="text-right" title="How much of the engine's KV cache requests hold">
                      KV
                    </TableHead>
                    <TableHead className="text-right" title="Tokens generated per second over the last minute, all requests together">
                      tok/s
                    </TableHead>
                    <TableHead className="text-right" title="How fast one request generates, from the last 20 streamed requests through the gateway">
                      Speed
                    </TableHead>
                    <TableHead className="text-right">Context</TableHead>
                    <TableHead className="text-right">Mem / node</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.map((d, i) => (
                    <TableRow key={d.id} data-testid="deployment-row" className="enter-fade-up" style={stagger(i)}>
                      <TableCell>
                        <Link to="/deployments/$deploymentId" params={{ deploymentId: d.id }} className="font-medium hover:underline">
                          {d.displayName}
                        </Link>
                        <div className="font-mono text-xs text-muted-foreground">
                          {[d.model, d.quant, `:${d.port}`].filter(Boolean).join(' · ')}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="secondary">{d.engine}</Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-2">
                          {d.replicas.map((r) => (
                            <NodesChain key={r.id} ids={r.nodeIds} />
                          ))}
                        </div>
                      </TableCell>
                      <TableCell>
                        <DeploymentStatusText status={d.status} />
                      </TableCell>
                      <TableCell className="text-right text-xs whitespace-nowrap" data-testid="deployment-queue">
                        {d.running == null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <div>
                            <div>
                              <span className="font-mono text-sm tabular-nums">{formatNumber(d.running)}</span> running
                            </div>
                            {d.waiting != null && d.waiting > 0 && (
                              <div className="text-level-warn">
                                <span className="font-mono tabular-nums">{formatNumber(d.waiting)}</span> waiting
                              </div>
                            )}
                            {d.background != null && d.background > 0 && (
                              <div className="text-muted-foreground" title="The server’s own tasks: it prepares each chat’s next turn while no request needs it">
                                <span className="font-mono tabular-nums">{formatNumber(d.background)}</span> background
                              </div>
                            )}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums">{d.kvPct == null ? <span className="text-muted-foreground">—</span> : formatPercent(d.kvPct)}
                      </TableCell>
                      <TableCell
                        className="text-right font-mono tabular-nums"
                        title={d.tokensPerSecFrom === 'gateway' ? 'Gateway traffic only: this engine reports no token counter' : d.tokensPerSecFrom === 'pending' ? 'Not known yet: it takes two readings of the engine’s counter, 15 s apart' : undefined}
                      >
                        {d.tokensPerSecFrom === 'pending' ? <span className="text-muted-foreground">—</span> : formatCompact(d.tokensPerSec)}
                        {d.tokensPerSecFrom === 'gateway' && <span className="text-muted-foreground">*</span>}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums">
                        {d.decodeTokensPerSec == null ? <span className="text-muted-foreground">—</span> : `${Math.round(d.decodeTokensPerSec)} tok/s`}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums">{formatCompact(d.contextLength)}</TableCell>
                      <TableCell className="text-right font-mono tabular-nums">{d.memoryGBPerNode} GB</TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="outline" onClick={() => setStopping(d)}>
                          <Square />
                          Stop
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {list.some((d) => d.tokensPerSecFrom === 'gateway') && (
                <p className="border-t px-4 py-2 text-xs text-muted-foreground">* Gateway traffic only. This engine reports no token counter, so requests sent straight to it don't show.</p>
              )}
            </Card>
          )}
        </QueryState>
        <LaunchersCard />
      </PageBody>
      <Dialog open={stopping !== null} onOpenChange={(o) => !o && setStopping(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stop {stopping?.model}?</DialogTitle>
            <DialogDescription>Agents requesting this model will get 404 from the gateway. Its nodes become free.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStopping(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (stopping) stop.mutate(stopping.id)
                setStopping(null)
              }}
            >
              Stop deployment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
