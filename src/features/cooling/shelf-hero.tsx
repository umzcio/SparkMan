import { Thermometer } from 'lucide-react'
import type { CoolingState, FleetNode, RackFan } from '@/api/types'
import { Faceplate } from '@/components/faceplate'
import { curveDuty } from '@/lib/cooling'
import { formatTemp } from '@/lib/format'
import { useTempUnit } from '@/lib/use-temp-unit'
import { cn } from '@/lib/utils'
import { FanBlade } from './fan-blade'
import { FAN_COLORS, RACK_COLOR } from './fan-colors'

/** temperature chip colour from where the reading sits on the fan curve */
function heat(node: FleetNode, curve: CoolingState['policy']['curve']): string {
  if (!node.live) return 'bg-muted text-muted-foreground'
  const d = curveDuty(curve, node.live.gpuTempC)
  if (d >= 85) return 'bg-level-error/15 text-level-error'
  if (d >= 55) return 'bg-level-warn/15 text-level-warn'
  return 'bg-brand/15 text-brand'
}

/**
 * The fan shelf with the fans standing in front of it. Fans are physical, so they keep their places;
 * which fan a box follows (its zone) shows as the coloured bar above it. Above the shelf sits the rack fan:
 * the four fans on the rack's roof, one channel, with no zone; and the rack-air probe.
 */
export function ShelfHero({ cooling, nodes }: { cooling: CoolingState; nodes: FleetNode[] }) {
  const [unit] = useTempUnit()
  const shelf = nodes.filter((n) => n.rack.shelf === cooling.shelf).sort((a, b) => a.rack.slot - b.rack.slot)
  const color = (fanId: string) => FAN_COLORS[cooling.fans.findIndex((f) => f.id === fanId) % FAN_COLORS.length]
  return (
    <div className="overflow-hidden rounded-xl border bg-card p-3 md:p-5" data-testid="shelf-hero">
      <div className="mx-auto max-w-3xl space-y-3">
        {cooling.rack && <RackRoof rack={cooling.rack} />}
        <div className="grid gap-1.5 md:gap-2.5" style={{ gridTemplateColumns: `repeat(${shelf.length}, minmax(0, 1fr))` }}>
          {shelf.map((n) => {
            const fan = cooling.fans.find((f) => f.nodeIds.includes(n.id))
            return (
              <div key={n.id} className="flex flex-col items-center gap-1" data-testid="hero-box" data-node={n.id} data-fan={fan?.id ?? 'none'}>
                <span
                  className={cn('h-1 w-full rounded-full', !fan && 'border border-dashed border-muted-foreground/40')}
                  style={fan ? { background: color(fan.id) } : undefined}
                  title={fan ? `Follows ${fan.name}` : 'No fan'}
                />
                <Faceplate model={n.model} className={cn('w-full', !n.live && 'opacity-40 grayscale')} />
                <span className="w-full truncate text-center font-mono text-[9px] text-muted-foreground md:text-[11px]">{n.id}</span>
                <span className={cn('rounded px-1 font-mono text-[9px] tabular-nums md:text-xs', heat(n, cooling.policy.curve))} data-testid="hero-temp">
                  {n.live ? formatTemp(n.live.gpuTempC, unit) : 'no data'}
                </span>
              </div>
            )
          })}
        </div>
        <div className="grid" style={{ gridTemplateColumns: `repeat(${cooling.fans.length}, minmax(0, 1fr))` }}>
          {cooling.fans.map((f) => (
            <div key={f.id} className="flex flex-col items-center gap-1" data-testid="hero-fan" data-fan={f.id} data-spinning={f.rpm > 0 ? 'true' : 'false'}>
              <FanBlade rpm={f.rpm} maxRpm={cooling.maxRpm} stalled={f.stalled} className="size-16 md:size-24" />
              <span className="inline-flex items-center gap-1.5 text-[10px] font-medium md:text-xs">
                <span className="size-2 rounded-full" style={{ background: color(f.id) }} aria-hidden />
                {f.name}
              </span>
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground md:text-xs">
                {f.duty}% · {f.rpm.toLocaleString()} rpm
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** the rack's roof: four fans on one splitter, drawn as one channel, and the probe hanging in the rack air */
function RackRoof({ rack }: { rack: RackFan }) {
  const [unit] = useTempUnit()
  const rpm = rack.rpm ?? 0
  return (
    <div className="space-y-2">
      <div
        className={cn('flex items-center justify-center gap-3 rounded-lg border border-dashed px-3 py-2 md:gap-5', rack.stalled && 'border-level-error/60')}
        data-testid="hero-rack-fan"
        data-spinning={rpm > 0 ? 'true' : 'false'}
        title="Rack fan: four 120 mm fans on the rack's roof, one channel, no zone"
      >
        <div className="flex gap-1 md:gap-2">
          {[0, 1, 2, 3].map((i) => (
            <FanBlade key={i} rpm={rpm} maxRpm={rack.maxRpm || 1} stalled={rack.stalled} className="size-9 md:size-12" />
          ))}
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="inline-flex items-center gap-1.5 text-[10px] font-medium md:text-xs">
            <span className="size-2 rounded-full" style={{ background: RACK_COLOR }} aria-hidden />
            {rack.name}
          </span>
          <span className="font-mono text-[10px] tabular-nums text-muted-foreground md:text-xs" data-testid="hero-rack-reading">
            {rack.supported ? `${rack.duty}% · ${rpm.toLocaleString()} rpm` : 'needs firmware 0.2'}
          </span>
          <span className="text-[10px] text-muted-foreground md:text-xs">4 × 120 mm · roof</span>
        </div>
      </div>
      <div className="flex justify-end">
        <span
          className={cn('inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[9px] tabular-nums md:text-xs', rack.probeLost ? 'bg-level-error/15 text-level-error' : 'bg-muted text-muted-foreground')}
          data-testid="hero-rack-air"
          title={rack.probeId ? `Rack-air probe ${rack.probeId}` : 'No rack-air probe yet'}
        >
          <Thermometer className="size-3" aria-hidden />
          rack air {rack.tempC !== null ? formatTemp(rack.tempC, unit, { digits: 1 }) : rack.probeLost ? 'probe lost' : 'no probe'}
        </span>
      </div>
    </div>
  )
}
