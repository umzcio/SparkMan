import type { Deployment, FleetNode, NodeStatus } from '@/api/types'
import { NodeStatusDot, STATUS_LABEL } from '@/components/node-status-dot'
import { UsageBar } from '@/components/usage-bar'
import { formatDuration, formatTemp, formatWatts } from '@/lib/format'
import { useTempUnit } from '@/lib/use-temp-unit'

/** the light on a node's front */
export const NODE_LED: Record<NodeStatus, string> = {
  online: 'bg-[#76b900] shadow-[0_0_6px_1px_#76b900]',
  degraded: 'bg-[#f5a524] shadow-[0_0_6px_1px_#f5a524] motion-safe:animate-pulse',
  offline: 'bg-[#f2545b]/80',
  rebooting: 'bg-[#5b7cfa] shadow-[0_0_6px_1px_#5b7cfa] motion-safe:animate-pulse',
}

// the status LED sits top-right, clear of each front's logo; the Lenovo's PGX logo is there, so its LED goes top-left
export const NODE_LED_SIDE: Partial<Record<FleetNode['model'], string>> = { 'Lenovo ThinkStation PGX': 'left-[9%]' }
export const MODEL_SHORT: Record<FleetNode['model'], string> = { 'DGX Spark FE': 'DGX Spark', 'Dell Pro Max GB10': 'Dell Pro Max GB10', 'ASUS GX10': 'ASUS Ascent GX10', 'Lenovo ThinkStation PGX': 'Lenovo ThinkStation PGX' }

/** A node at a glance, for the card that opens over its front: what it runs, its load and temperature. */
export function NodeQuickStats({ node, deployment, now }: { node: FleetNode; deployment?: Deployment; now: number }) {
  const [unit] = useTempUnit()
  const live = node.live
  return (
    <div className="space-y-3" data-testid="rack-quick-stats">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 font-mono text-sm font-medium">
            <NodeStatusDot status={node.status} />
            {node.id}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {MODEL_SHORT[node.model]} · shelf {node.rack.shelf}, slot {node.rack.slot}
          </div>
        </div>
        <span className="text-xs text-muted-foreground">{STATUS_LABEL[node.status]}</span>
      </div>
      <div className="truncate rounded-md bg-surface-2 px-2 py-1 font-mono text-xs">
        {deployment ? `${deployment.title ?? deployment.model} · ${deployment.engine}` : live ? 'idle — no deployment' : 'unreachable'}
        {(node.maintenance || node.drained) && <span className="ml-2 text-level-warn">{node.maintenance ? 'maintenance' : 'drained'}</span>}
      </div>
      {live ? (
        <div className="grid grid-cols-4 gap-2">
          <UsageBar label="GPU" value={live.gpuUtil} />
          <UsageBar label="Mem" value={(live.memUsedGB / node.memoryGB) * 100} />
          <UsageBar label="Temp" value={live.gpuTempC} format={(v) => formatTemp(v, unit)} />
          <UsageBar label="Power" value={live.gpuPowerW == null ? null : (live.gpuPowerW / 140) * 100} format={() => formatWatts(live.gpuPowerW)} />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No live metrics while the node is {node.status}.</p>
      )}
      <div className="flex justify-between font-mono text-[11px] text-muted-foreground">
        <span>{node.ip}</span>
        <span>{node.status === 'offline' ? 'down' : `up ${formatDuration(now - node.bootedAt)}`}</span>
      </div>
      {live?.throttling && <p className="text-xs text-level-warn">Thermal throttling</p>}
    </div>
  )
}
