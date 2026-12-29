import { Link } from '@tanstack/react-router'
import { Check, ChevronDown, ChevronRight, Server } from 'lucide-react'
import { HostMark, HostTag, systemName, type HostState } from '@/components/host-mark'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { hostOf, type Row } from '@/host-sessions/arrange'
import type { HostInfo, OtherHost } from '@/host-sessions/protocol'
import { cn } from '@/lib/utils'
import { usePhone } from './phone'
import type { Agent } from './use-agent'

/** A machine with coding agents: this one, with an empty id, or another. */
export interface Machine extends HostInfo {
  id: string
  state: HostState
  /** at work, or waiting for somebody */
  active: number
  why?: string
  /** its helper isn't the same as this SparkMan */
  outdated?: boolean
}

export function machinesOf(here: HostInfo | undefined, others: OtherHost[], rows: Row[]): Machine[] {
  const of = (id: string, info: HostInfo, online: boolean, why?: string, outdated = false): Machine => {
    const active = rows.filter((r) => hostOf(r) === id && r.state !== 'recent').length
    return { id, name: info.name, os: info.os, active, state: !online ? 'offline' : active > 0 ? 'active' : 'online', ...(why ? { why } : {}), ...(outdated ? { outdated } : {}) }
  }
  return [...(here ? [of('', here, true)] : []), ...others.map((o) => of(o.id, o, o.online, o.why, o.outdated && !o.updating))]
}

export const MachineTag = ({ machine: { name, os, state }, className }: { machine: Machine; className?: string }) => <HostTag name={state === 'offline' ? `${name} · offline` : name} os={os} state={state} className={className} />

/** Which machine's sessions are in the list. */
export function HostFilter({ machines, value, onChange }: { machines: Machine[]; value: string | null; onChange: (id: string | null) => void }) {
  const chosen = machines.find((m) => m.id === value)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn('flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 transition-colors duration-150 outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted/60 aria-expanded:text-foreground', chosen && 'text-foreground')} title="Which host’s sessions are listed">
        {chosen ? <HostMark os={chosen.os} state={chosen.state} /> : <Server className="size-3.5" />}
        <span className="truncate">{chosen?.name ?? 'All hosts'}</span>
        <ChevronDown className="size-3 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="phone-sheet w-56">
        <HostItems {...{ machines, onChange }} value={chosen?.id ?? null} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Also part of the menu a phone has for the list. */
export function HostItems({ machines, value, onChange }: { machines: Machine[]; value: string | null; onChange: (id: string | null) => void }) {
  const check = (on: boolean) => <Check className={cn('ml-auto', !on && 'invisible')} />
  return (
    <>
      <DropdownMenuItem onSelect={() => onChange(null)}>
        <Server />
        All hosts
        {check(value === null)}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {machines.map((m) => (
        <DropdownMenuItem key={m.id} onSelect={() => onChange(m.id)}>
          <span className="grid size-4 place-items-center">
            <HostMark os={m.os} state={m.state} />
          </span>
          <span className="truncate">{m.name}</span>
          {m.state === 'offline' && <span className="text-xs text-muted-foreground">offline</span>}
          {check(value === m.id)}
        </DropdownMenuItem>
      ))}
    </>
  )
}

/** The machines, what goes on there, and which agents they have. */
export function HostsButton({ machines, agents, className }: { machines: Machine[]; agents: Agent[]; className?: string }) {
  const phone = usePhone()
  return (
    <Popover modal={phone}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className={cn('size-8 text-muted-foreground aria-expanded:bg-secondary aria-expanded:text-foreground max-md:size-11', className)} aria-label="Hosts" title="Hosts" data-testid="hosts">
          <Server />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="phone-sheet w-88 max-w-[calc(100vw-1.5rem)] gap-0 p-2" aria-label="Hosts" data-testid="host-table">
        <h2 className="px-2 pt-1 pb-2 text-sm font-medium">Hosts</h2>
        <ul>
          {machines.map((m) => {
            const has = agents.filter((a) => a.health && (a.provider.host?.id ?? '') === m.id)
            const off = m.state === 'offline'
            return (
              <li key={m.id} className="flex items-center gap-3 rounded-lg px-2 py-2" data-host={m.id}>
                <HostMark os={m.os} state={m.state} className="size-5.5" />
                <span className={cn('min-w-0 flex-1', off && 'opacity-55')}>
                  <span className="block truncate text-sm font-medium">{m.name}</span>
                  <span className="block truncate text-xs text-muted-foreground" title={off ? m.why : undefined}>
                    {[systemName(m.os), ...(m.id === '' ? ['this host'] : []), off ? 'offline' : m.active > 0 ? `${m.active} active` : 'quiet'].join(' · ')}
                  </span>
                  {m.outdated && !off && <span className="block text-xs text-level-warn">Update needed</span>}
                </span>
                <span className={cn('flex shrink-0 gap-1.5', off && 'opacity-45 grayscale')}>
                  {has.map(({ provider: { scope, name, Mark } }) => (
                    <Mark key={scope} className="size-3.5" label={name} />
                  ))}
                </span>
              </li>
            )
          })}
        </ul>
        <Link to="/settings" search={{ section: 'hosts' }} className="mt-1 flex items-center justify-between rounded-lg border-t px-2 py-2 text-xs text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          Versions and updates
          <ChevronRight className="size-3.5" />
        </Link>
      </PopoverContent>
    </Popover>
  )
}
