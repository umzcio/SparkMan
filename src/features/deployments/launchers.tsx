import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronRight, MoreHorizontal, Play, Plus } from 'lucide-react'
import { useState } from 'react'
import type { Launcher } from '@/api/types'
import { MakerLogo } from '@/components/maker-logo'
import { NodesChain } from '@/components/nodes-chain'
import { EmptyState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDateTime, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'
import { canStart, inTheWayText, makerFor, matches, mayStart, setupsOf, titleOf, type Fleet, type Setup } from './data'
import { LauncherItems, type LauncherActions } from './launcher-actions'

export interface LauncherFilter {
  q?: string
  node?: string
  /** only setups that can start now */
  ready?: boolean
}

// under lg there is no room for the columns: the name with its buttons, the nodes under it
const GRID = 'lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.35fr)_minmax(0,1fr)_84px_128px]'

/** places that can start first, then ones that might, else as they come: the latest started first */
const readyFirst = (places: Launcher[], fleet: Fleet) => {
  const rank = (l: Launcher) => (canStart(l, fleet) ? 0 : mayStart(l, fleet) ? 1 : 2)
  return [...places].sort((a, b) => rank(a) - rank(b))
}

/** Starts a setup where it fits; one with several places asks which. */
export function StartButton({ places, fleet, act }: { places: Launcher[]; fleet: Fleet; act: LauncherActions }) {
  if (places.length === 1) {
    return (
      <Button size="sm" variant="outline" disabled={act.starting} onClick={() => act.start(places[0])}>
        <Play />
        Start
      </Button>
    )
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" disabled={act.starting}>
          <Play />
          Start on
          <ChevronDown className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        {readyFirst(places, fleet).map((l) => {
          const ok = canStart(l, fleet)
          return (
            <DropdownMenuItem key={l.id} disabled={!ok && !mayStart(l, fleet)} onSelect={() => act.start(l)} className="justify-between gap-3">
              <span className="font-mono text-xs">{l.nodeIds.join(' + ')}</span>
              <span className={cn('truncate text-xs', ok ? 'text-brand' : 'text-muted-foreground')}>{ok ? 'Free' : inTheWayText([l], fleet)}</span>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** where a setup can run: the first two places, free ones first, then how many more */
function Places({ places, fleet }: { places: Launcher[]; fleet: Fleet }) {
  const all = readyFirst(places, fleet)
  const show = all.slice(0, all[0].nodeIds.length > 2 ? 1 : 2)
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {show.map((l, i) => (
        <span key={l.id} className="inline-flex items-center gap-1.5">
          {i > 0 && <span className="text-xs text-muted-foreground">or</span>}
          <NodesChain ids={l.nodeIds} dim={(id) => fleet.block(id) !== null} />
        </span>
      ))}
      {all.length > show.length && (
        <span className="text-xs text-muted-foreground tabular-nums" title={all.slice(show.length).map((l) => l.nodeIds.join(' + ')).join('\n')}>
          +{all.length - show.length} more
        </span>
      )}
    </span>
  )
}

function SetupMenu({ s, fleet, act }: { s: Setup; fleet: Fleet; act: LauncherActions }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="ghost" className="size-8" aria-label={`${s.title} actions`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {s.places.length === 1 ? (
          <LauncherItems l={s.places[0]} act={act} fleet={fleet} />
        ) : (
          // each place is a launcher of its own
          s.places.map((l) => (
            <DropdownMenuSub key={l.id}>
              <DropdownMenuSubTrigger className="font-mono text-xs">{l.nodeIds.join(' + ')}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-52">
                <LauncherItems l={l} act={act} fleet={fleet} />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SetupRow({ s, fleet, act, now }: { s: Setup; fleet: Fleet; act: LauncherActions; now: number }) {
  const ok = s.places.some((l) => canStart(l, fleet))
  const at = s.places[0].lastStartedAt
  // how its last stop or copy went, when that is worth knowing
  const note = s.places.find((l) => l.detail)?.detail
  const says = ok ? note : inTheWayText(s.places, fleet)
  return (
    <div className={cn('grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b px-4 py-1.5 transition-colors last:border-0 hover:bg-muted/40 max-lg:py-2.5', GRID)} data-testid="launcher-row">
      <Link to="/deployments/$deploymentId" params={{ deploymentId: s.id }} className="group/name flex min-w-0 items-center gap-2.5" title={s.places[0].name}>
        <MakerLogo maker={makerFor(s.places[0])} size="sm" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium group-hover/name:underline">{s.title}</span>
          {s.build && <span className="block truncate text-xs text-muted-foreground">{s.build}</span>}
        </span>
      </Link>
      <div className="min-w-0 max-lg:order-3 max-lg:col-span-2">
        <Places places={s.places} fleet={fleet} />
      </div>
      <div className="min-w-0 truncate text-xs text-muted-foreground max-lg:hidden" title={says ?? undefined}>
        {says}
      </div>
      <div className="text-xs whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden" title={at ? formatDateTime(at) : undefined}>
        {at ? formatRelative(at, now) : 'never'}
      </div>
      <div className="flex items-center justify-end gap-1">
        {ok ? <StartButton places={s.places} fleet={fleet} act={act} /> : <span className="text-xs text-muted-foreground lg:hidden">in use</span>}
        <SetupMenu s={s} fleet={fleet} act={act} />
      </div>
    </div>
  )
}

/** The launchers that don't run now, a line per setup: the ones that can start, then the ones whose nodes are taken. */
export function LaunchersView({ launchers, fleet, act, now, filter, onFilter }: { launchers: Launcher[]; fleet: Fleet; act: LauncherActions; now: number; filter: LauncherFilter; onFilter: (p: Partial<LauncherFilter>) => void }) {
  // the address follows the box, not the other way around, so typing never waits for it
  const [q, setQ] = useState(filter.q ?? '')
  const [showArchived, setShowArchived] = useState(false)
  if (!launchers.length) {
    return (
      <EmptyState
        title="No launchers"
        description="Add a launcher to put a model on the fleet: a model from the library, or a folder on the head node with your start.sh (and stop.sh)."
        action={
          <Button variant="outline" onClick={act.add}>
            <Plus />
            Add launcher
          </Button>
        }
      />
    )
  }
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const found = launchers.filter((l) => (!filter.node || l.nodeIds.includes(filter.node)) && matches(l, words))
  const idle = setupsOf(found.filter((l) => !l.archived && l.state === 'idle'))
  const ready = idle.filter((s) => s.places.some((l) => canStart(l, fleet)))
  const taken = idle.filter((s) => !ready.includes(s))
  const archived = setupsOf(found.filter((l) => l.archived && l.state === 'idle'))
  const runs = found.filter((l) => l.state !== 'idle')
  const filtered = words.length > 0 || filter.node !== undefined
  const none = idle.length
    ? `Every launcher${filtered ? ' that matches' : ''} needs a node that isn’t free. Stop a model on the Running tab to make room.`
    : runs.length
      ? `${titleOf(runs[0])}${runs.length > 1 ? ` and ${runs.length - 1} more` : ''} ${runs.length > 1 ? 'are' : 'is'} on the Running tab.`
      : filtered ? 'No launcher matches.' : 'Every launcher is running or archived.'
  const list = (rows: Setup[], way: string, dim = false) => (
    <Card className={cn('gap-0 py-0', dim && 'text-muted-foreground')}>
      <div className={cn('hidden h-10 items-center gap-x-4 border-b px-4 text-sm font-medium lg:grid', GRID)}>
        <span>Launcher</span>
        <span>Nodes</span>
        <span>{way}</span>
        <span className="whitespace-nowrap">Last started</span>
        <span />
      </div>
      {rows.map((s) => (
        <SetupRow key={s.id} s={s} fleet={fleet} act={act} now={now} />
      ))}
    </Card>
  )
  const section = (rows: Setup[], label: string, way: string) => (
    <section aria-label={label} className="flex flex-col gap-3">
      <h2 className="text-sm font-medium">
        {label} <span className="ml-1 font-normal text-muted-foreground tabular-nums">{rows.length}</span>
      </h2>
      {rows.length ? list(rows, way) : <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{none}</p>}
    </section>
  )
  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="search" aria-label="Filter launchers">
        <Input
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            onFilter({ q: e.target.value || undefined })
          }}
          placeholder="Search name, notes, folder, node"
          aria-label="Search launchers"
          className="h-8 max-w-72 min-w-48 flex-1 max-md:max-w-none max-md:basis-full"
        />
        <Select value={filter.ready ? 'ready' : 'all'} onValueChange={(v) => onFilter({ ready: v === 'ready' || undefined })}>
          <SelectTrigger size="sm" className="w-36" aria-label="Show">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All launchers</SelectItem>
            <SelectItem value="ready">Can start now</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filter.node ?? 'all'} onValueChange={(v) => onFilter({ node: v === 'all' ? undefined : v })}>
          <SelectTrigger size="sm" className="w-32" aria-label="Node">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All nodes</SelectItem>
            {[...fleet.nodes.keys()].map((id) => (
              <SelectItem key={id} value={id}>
                {id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" className="md:ml-auto" onClick={act.add}>
          <Plus />
          Add launcher
        </Button>
      </div>
      {section(ready, 'Can start now', '')}
      {!filter.ready && taken.length > 0 && section(taken, 'Nodes in use', 'In use by')}
      {!filter.ready && archived.length > 0 && (
        <div className="flex flex-col gap-3">
          <Button variant="ghost" size="sm" className="self-start" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}>
            <ChevronRight className={cn('transition-transform', showArchived && 'rotate-90')} />
            Archived ({archived.length})
          </Button>
          {showArchived && list(archived, 'In use by', true)}
        </div>
      )}
    </>
  )
}
