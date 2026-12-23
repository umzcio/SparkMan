import { Link } from '@tanstack/react-router'
import type { Deployment, FleetNode } from '@/api/types'
import { Faceplate } from '@/components/faceplate'
import { NODE_LED, NODE_LED_SIDE, NodeQuickStats } from '@/components/node-quick-stats'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { cn } from '@/lib/utils'

/** One node's front as in the rack on the Overview, small: its light, its GPU load, the quick stats when pointed at. */
function Front({ node, deployment, now }: { node: FleetNode; deployment?: Deployment; now: number }) {
  const gpu = node.live?.gpuUtil ?? 0
  return (
    <HoverCard openDelay={80} closeDelay={60}>
      <HoverCardTrigger asChild>
        <Link
          to="/nodes/$nodeId"
          params={{ nodeId: node.id }}
          aria-label={`${node.id}, GPU ${node.live ? `${Math.round(gpu)}%` : 'unknown'}`}
          className="group/front flex w-5 flex-col items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring lg:w-6"
        >
          <span className={cn('relative block w-full transition-transform duration-200 ease-(--ease-out-strong) group-hover/front:-translate-y-0.5', !node.live && 'brightness-50 saturate-0')}>
            <Faceplate model={node.model} className="block h-auto w-full rounded-[2px]" />
            <span className={cn('absolute top-[4%] size-1 rounded-full', NODE_LED_SIDE[node.model] ?? 'right-[10%]', NODE_LED[node.status])} />
          </span>
          <span className="h-[3px] w-full overflow-hidden rounded-full bg-foreground/10">
            <span className="block h-full origin-left rounded-full bg-brand transition-transform duration-500 ease-(--ease-out-strong)" style={{ transform: `scaleX(${gpu / 100})` }} />
          </span>
        </Link>
      </HoverCardTrigger>
      <HoverCardContent side="top" className="w-72">
        <NodeQuickStats node={node} deployment={deployment} now={now} />
      </HoverCardContent>
    </HoverCard>
  )
}

/** The nodes one model runs on, framed together when it spans several; without a model, just side by side. */
export function Fronts({ ids, nodes, deployment, now }: { ids: string[]; nodes: Map<string, FleetNode>; deployment?: Deployment; now: number }) {
  return (
    <span className={cn('inline-flex w-fit flex-wrap gap-1 rounded-md border p-1', ids.length > 1 && deployment ? 'border-brand/30 bg-brand/5' : 'border-transparent')}>
      {ids.map((id) => {
        const node = nodes.get(id)
        return node && <Front key={id} node={node} deployment={deployment} now={now} />
      })}
    </span>
  )
}
