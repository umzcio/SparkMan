import { Link } from '@tanstack/react-router'
import { Copy, MoreHorizontal, Play, Square } from 'lucide-react'
import type { ReactNode } from 'react'
import type { DeploymentUse, FleetNode } from '@/api/types'
import { MakerLogo } from '@/components/maker-logo'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { formatCompact, formatNumber } from '@/lib/format'
import { stagger } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { copyText } from './copy'
import { buildLine, makerFor, nameOf, ordered, span, stateOf, type Fleet, type Up } from './data'
import { Doing } from './doing'
import { Fronts } from './fronts'
import { LauncherItems, type LauncherActions } from './launcher-actions'
import { SpeedLine } from './speed-line'
import { useStopDialog } from './stop-dialog'
import { UsedBy } from './used-by'

// phones: the name with its buttons, the rest under it; wider: two lines; from xl one line under column headings
const GRID = 'xl:grid-cols-[124px_minmax(0,1.1fr)_minmax(0,1.35fr)_250px_100px_112px]'
const ROW = 'grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-3 border-b px-4 py-3 last:border-0 lg:gap-x-5'

const EMPTY_HOUR = Array<null>(60).fill(null)
/** the weekday and time, or the date once the weekday could be another week's */
const since = (t: number, now: number) =>
  new Date(t).toLocaleString('en-US', now - t < 6 * 86_400_000 ? { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : { month: 'short', day: 'numeric' }).replace(',', '')

function RowMenu({ u, fleet, act }: { u: Up; fleet: Fleet; act: LauncherActions }) {
  const head = fleet.nodes.get(u.nodeIds[0])
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="ghost" className="size-8" aria-label={`${nameOf(u)} actions`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={() => void copyText(`http://${head?.hostname ?? u.nodeIds[0]}:${u.d.port}/v1`)}>
          <Copy />
          Copy its address
        </DropdownMenuItem>
        {u.l && <LauncherItems l={u.l} act={act} fleet={fleet} />}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Speed({ u, use }: { u: Up; use: DeploymentUse | null | undefined }) {
  const { d } = u
  const v = d.tokensPerSec
  return (
    <div className="w-[100px] shrink-0 tabular-nums" data-testid="deployment-speed">
      <div
        className="leading-tight whitespace-nowrap"
        title={d.tokensPerSecFrom === 'gateway' ? 'Gateway traffic only: this engine reports no token counter' : d.tokensPerSecFrom === 'pending' ? 'Not known yet: it takes two readings of the engine’s counter, 15 s apart' : 'Over the last minute, all requests together'}
      >
        <span className="font-mono text-[15px]">{d.tokensPerSecFrom === 'pending' ? '—' : v < 0.05 ? '0' : v < 100 ? v.toFixed(1) : formatNumber(v)}</span> <span className="text-xs text-muted-foreground">tok/s</span>
      </div>
      <div className="mt-0.5 text-xs whitespace-nowrap text-muted-foreground">
        {d.running == null ? (use ? `${formatNumber(use.requests)} request${use.requests === 1 ? '' : 's'}/h` : '') : d.running === 0 ? 'no requests' : `${formatNumber(d.running)} request${d.running === 1 ? '' : 's'} now`}
      </div>
      {d.waiting != null && d.waiting > 0 && (
        <div className="text-xs whitespace-nowrap text-level-warn" title="Held until the engine has room">
          {formatNumber(d.waiting)} waiting
        </div>
      )}
      {d.background != null && d.background > 0 && (
        <div className="text-xs whitespace-nowrap text-muted-foreground/70" title="The server’s own tasks: it prepares each chat’s next turn while no request needs it">
          {formatNumber(d.background)} background
        </div>
      )}
    </div>
  )
}

function RunningRow({ u, use, fleet, now, act, onStop, index }: { u: Up; use: DeploymentUse | null | undefined; fleet: Fleet; now: number; act: LauncherActions; onStop: (u: Up) => void; index: number }) {
  const { d } = u
  const state = stateOf(u)
  const serving = state === 'serving'
  return (
    <div className={cn(ROW, 'enter-fade-up transition-colors hover:bg-muted/40 lg:grid-cols-[124px_minmax(0,1fr)_minmax(0,1.2fr)_112px]', GRID)} style={stagger(index)} data-testid="deployment-row">
      <span className="flex max-w-[108px] flex-wrap gap-1 lg:max-w-[124px]">
        {d.replicas.map((r) => (
          <Fronts key={r.id} ids={r.nodeIds} nodes={fleet.nodes} deployment={d} now={now} />
        ))}
      </span>
      <div className="flex min-w-0 items-start gap-2.5 lg:gap-3">
        <MakerLogo maker={makerFor(u.l, d)} className="mt-0.5 max-lg:size-7 max-lg:rounded-md" />
        <div className="min-w-0">
          <Link to="/deployments/$deploymentId" params={{ deploymentId: d.id }} className="text-[15px] leading-snug font-medium break-words hover:underline" title={u.l?.name ?? d.displayName}>
            {nameOf(u)}
          </Link>
          {buildLine(u.l) && <div className="mt-0.5 text-xs text-muted-foreground" data-testid="build">{buildLine(u.l)}</div>}
          <div className="mt-0.5 font-mono text-xs text-muted-foreground">{d.replicas.map((r) => r.nodeIds.join(' + ')).join(', ')}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {[d.engine === 'Script' ? null : d.engine, d.contextLength ? `${formatCompact(d.contextLength)} context` : null, d.stoppable === false ? 'started outside SparkMan' : null].filter(Boolean).join(' · ')}
          </div>
        </div>
      </div>
      {/* phones: the buttons sit beside the name */}
      <div className="flex items-center justify-end gap-1 self-start lg:order-2 lg:self-center xl:order-4">
        {state !== 'failed' && d.stoppable !== false && (
          <Button size="sm" variant="outline" disabled={state === 'stopping'} onClick={() => onStop(u)} aria-label={`Stop ${nameOf(u)}`} className="max-lg:size-8 max-lg:p-0">
            <Square />
            <span className="max-lg:hidden">Stop</span>
          </Button>
        )}
        <RowMenu u={u} fleet={fleet} act={act} />
      </div>
      {/* nothing to measure while it isn't serving, so what it is doing takes the room */}
      <div className={cn('col-span-3 min-w-0 lg:order-1 lg:col-span-1', !serving && 'xl:col-span-3')} data-testid="used-by">
        {serving ? <UsedBy d={d} use={use} now={now} /> : <Doing u={u} fleet={fleet} now={now} act={act} onStop={onStop} />}
      </div>
      {serving && (
        <div className="col-span-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 lg:order-3 lg:col-span-2 lg:col-start-2 xl:contents">
          <div className="flex min-w-0 items-center gap-3 xl:order-2">
            <SpeedLine line={use?.speed ?? EMPTY_HOUR} now={now} className="min-w-0 flex-1" />
            <Speed u={u} use={use} />
          </div>
          <div className="tabular-nums xl:order-3">
            <div className="font-mono text-[15px] leading-tight whitespace-nowrap">{span(now - d.createdAt)}</div>
            <div className="mt-0.5 text-xs whitespace-nowrap text-muted-foreground">since {since(d.createdAt, now)}</div>
          </div>
        </div>
      )}
    </div>
  )
}

function NodesRow({ ids, fleet, now, title, tone, action, testId, children }: { ids: string[]; fleet: Fleet; now: number; title: string; tone?: string; action?: ReactNode; testId: string; children: ReactNode }) {
  // more fronts than the column holds go on a line of their own
  const many = ids.length > 4
  return (
    <div className={cn(ROW, 'py-3.5', many ? 'grid-cols-[minmax(0,1fr)_auto]' : 'lg:grid-cols-[124px_minmax(0,1fr)_auto]')} data-testid={testId}>
      <span className={cn(many && 'col-span-2')}>
        <Fronts ids={ids} nodes={fleet.nodes} now={now} />
      </span>
      <div className="min-w-0">
        <div className={cn('text-[15px] font-medium text-muted-foreground', tone)}>{title}</div>
        <div className="mt-0.5 font-mono text-xs text-muted-foreground">{ids.join(' + ')}</div>
        <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">{children}</div>
      </div>
      {action}
    </div>
  )
}

const AWAY = [
  { kind: 'maintenance', title: 'In maintenance', says: 'Alerts are muted, and nothing starts here until it ends.' },
  { kind: 'drained', title: 'Drained', says: 'Nothing starts here until it is back in service.' },
  { kind: 'rebooting', title: 'Rebooting', says: 'Nothing starts here until it is back.' },
  { kind: 'offline', title: 'Offline', says: 'Not answering SparkMan.' },
] as const

/** the nodes no model holds: free ones, ones something else is using, and ones that are away */
function OtherNodes({ fleet, now, free, onStart }: { fleet: Fleet; now: number; free: string; onStart: () => void }) {
  const ids = (kind: string | undefined) => [...fleet.nodes.keys()].filter((id) => fleet.block(id)?.kind === kind)
  const idle = ids(undefined)
  const row = { fleet, now }
  return (
    <>
      {idle.length > 0 && (
        <NodesRow
          {...row}
          ids={idle}
          title="Free"
          tone="text-brand"
          testId="free-row"
          action={
            <Button size="sm" variant="outline" onClick={onStart}>
              <Play />
              Start a model
            </Button>
          }
        >
          {free}
        </NodesRow>
      )}
      {ids('busy').map((id) => {
        const live = (fleet.nodes.get(id) as FleetNode).live!
        return (
          <NodesRow key={id} {...row} ids={[id]} title="No model, but busy" testId="busy-row">
            {Math.round(live.memUsedGB)} GB in use, GPU {Math.round(live.gpuUtil)}%, but no launcher runs there.
          </NodesRow>
        )
      })}
      {AWAY.map(({ kind, title, says }) => {
        const there = ids(kind)
        return there.length > 0 && (
          <NodesRow key={kind} {...row} ids={there} title={title} testId={`${kind}-row`}>
            {says}
          </NodesRow>
        )
      })}
    </>
  )
}

/** Every node once: what runs on it and for whom, or that it is free. `free` says what could start on those. */
export function RunningView({ fleet, use, now, act, free, onStart }: { fleet: Fleet; use: DeploymentUse[] | null | undefined; now: number; act: LauncherActions; free: string; onStart: () => void }) {
  const by = new Map((use ?? []).map((x) => [x.deploymentId, x]))
  const { stop, dialog } = useStopDialog(fleet.up, by, now)
  return (
    <>
      <Card className="gap-0 py-0" data-testid="running">
        <div className={cn('hidden h-10 items-center gap-x-5 border-b px-4 text-sm font-medium xl:grid', GRID)}>
          <span>Nodes</span>
          <span>Model</span>
          <span>Used by</span>
          <span>Speed, last hour</span>
          <span>Up for</span>
          <span />
        </div>
        {ordered(fleet.up, by).map((u, i) => (
          <RunningRow key={u.d.id} u={u} use={use === null ? null : by.get(u.d.id)} fleet={fleet} now={now} act={act} onStop={stop} index={i} />
        ))}
        <OtherNodes fleet={fleet} now={now} free={free} onStart={onStart} />
      </Card>
      {dialog}
    </>
  )
}
