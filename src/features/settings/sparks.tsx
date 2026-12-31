import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { useFleetConfig, useNodes } from '@/api/hooks'
import { Faceplate } from '@/components/faceplate'
import { NodeStatusDot } from '@/components/node-status-dot'
import { QueryState } from '@/components/query-state'
import { Skeleton } from '@/components/ui/skeleton'
import { Facts, Group, Mono } from './row'

export function Sparks() {
  const config = useFleetConfig()
  const nodes = useNodes()
  const place = (id: string) => {
    const at = nodes.data?.find((n) => n.id === id)?.rack
    return at ? at.shelf * 100 + at.slot : Infinity
  }
  return (
    <QueryState query={config} skeleton={<Skeleton className="h-64" />}>
      {(c) => (
        <>
          <Group title="How SparkMan connects" bare>
            <Facts facts={[['Sign-in', 'SSH with a key, never a password'], ['User', <Mono>{c.sshUser}</Mono>], ['Key', <Mono>{c.sshKeyPath}</Mono>]]} />
          </Group>
          <Group title={`${c.hosts.length} Sparks`} foot="They come from the fleet file on SparkMan’s host." bare>
            <ul className="grid gap-2 max-md:gap-0 max-md:divide-y max-md:overflow-hidden max-md:rounded-xl max-md:border max-md:bg-card md:grid-cols-2 xl:grid-cols-3" data-testid="settings-hosts">
              {/* as they stand in the rack: top shelf first, left to right */}
              {[...c.hosts].sort((a, b) => place(a.id) - place(b.id) || 0).map((h) => {
                const n = nodes.data?.find((x) => x.id === h.id)
                return (
                  <li key={h.id} className="min-w-0">
                    <Link to="/nodes/$nodeId" params={{ nodeId: h.id }} className="flex min-h-14 items-center gap-3 px-4 py-2 transition-colors duration-150 hover:bg-hover active:bg-press md:rounded-lg md:border md:bg-card md:px-3">
                      {n ? <Faceplate model={n.model} className="h-9 w-auto" /> : <span className="h-9 w-3" />}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2 font-mono text-sm md:text-[13px]">
                          {n && <NodeStatusDot status={n.status} />}
                          <span className="truncate">{h.id}</span>
                          <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">{h.ip}</span>
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">{n?.model}</span>
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
                    </Link>
                  </li>
                )
              })}
            </ul>
          </Group>
        </>
      )}
    </QueryState>
  )
}
