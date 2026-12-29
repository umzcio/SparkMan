import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { HostMark, systemName } from '@/components/host-mark'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { PROVIDERS } from '@/features/host-sessions/providers'
import type { AgentVersions, Build, OtherHost } from '@/host-sessions/protocol'
import { hostsApi } from '@/host-sessions/session-api'
import { useHosts } from '@/host-sessions/use-hosts'
import { Group } from './row'

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const versionOf = ({ commit, date }: Build) => [commit ? `SparkMan ${commit}` : 'SparkMan', ...(date ? [day(date)] : [])].join(' · ')

/** The machines whose agents SparkCode shows: what runs on them, and updates of the helper. */
export function Hosts() {
  const queryClient = useQueryClient()
  const here = useQuery({ queryKey: ['host'], queryFn: hostsApi.here, retry: false })
  const { hosts, known } = useHosts()
  const versions = useQueries({
    queries: [undefined, ...hosts].map((h) => ({ queryKey: ['host-agents', h?.id ?? '', h?.build?.code ?? ''], queryFn: () => hostsApi.agents(h?.id), retry: false, enabled: h === undefined || h.online })),
  })
  /** what an update would cut off */
  const [cuts, setCuts] = useState<{ host: OtherHost; busy: string[] } | null>(null)
  const update = useMutation({
    mutationFn: ({ host, force }: { host: OtherHost; force: boolean }) => hostsApi.update(host.id, force),
    onSuccess: (said, { host }) => {
      setCuts('busy' in said ? { host, busy: said.busy } : null)
      return queryClient.invalidateQueries({ queryKey: ['hosts'] })
    },
    onError: (err) => toast.error(err.message),
  })
  const asked = update.isPending ? update.variables.host.id : null

  return (
    <>
      <Group>
        <ul className="divide-y" data-testid="settings-sparkcode-hosts">
          {here.data ? (
            <Host id="" name={here.data.name} os={here.data.os} online note="this host" build={here.data.build} agents={versions[0]} />
          ) : (
            <li className="px-5 py-4"><Skeleton className="h-10" /></li>
          )}
          {hosts.map((h, i) => (
            <Host key={h.id} id={h.id} name={h.name} os={h.os} online={h.online} build={h.build} why={h.why} failed={h.updateFailed} agents={versions[i + 1]}>
              {h.updating ? (
                <Badge variant="outline" className="gap-1.5 text-muted-foreground">
                  <LoaderCircle className="size-3 animate-spin" />
                  Updating…
                </Badge>
              ) : !h.online ? (
                <Badge variant="outline" className="text-muted-foreground">offline</Badge>
              ) : h.outdated ? (
                <Badge variant="outline" className="border-level-warn/40 text-level-warn">update needed</Badge>
              ) : (
                <Badge variant="outline" className="border-brand/40 text-brand">up to date</Badge>
              )}
              {h.outdated && h.online && !h.updating && (
                <Button size="sm" variant="outline" disabled={asked === h.id} onClick={() => update.mutate({ host: h, force: false })}>
                  Update
                </Button>
              )}
            </Host>
          ))}
        </ul>
      </Group>
      <p className="px-1 text-xs text-muted-foreground">
        {known && hosts.length === 0 ? 'Other machines can be here, too. ' : 'An update copies this SparkMan’s code to the host and restarts the helper there. Sessions in tmux go on. The agents’ own programs aren’t touched. '}
        To add a machine, run <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono">pnpm hosts:add &lt;ssh target&gt;</code> on this host.
      </p>
      <Dialog open={cuts !== null} onOpenChange={(open) => !open && setCuts(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{cuts?.host.name} is in the middle of something</DialogTitle>
            <DialogDescription>An update restarts the helper there. That stops these replies; the conversations stay, and you can go on with them afterwards.</DialogDescription>
          </DialogHeader>
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-lg border px-3 py-2 text-sm">
            {cuts?.busy.map((title, i) => <li key={i} className="truncate">{title}</li>)}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCuts(null)}>Not now</Button>
            <Button disabled={update.isPending} onClick={() => cuts && update.mutate({ host: cuts.host, force: true })}>Update anyway</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

interface HostProps {
  id: string
  name: string
  os: string
  online: boolean
  note?: string
  build?: Build
  why?: string
  failed?: string
  agents?: { data?: AgentVersions; isPending: boolean; isError: boolean }
  children?: React.ReactNode
}

function Host({ id, name, os, online, note, build, why, failed, agents, children }: HostProps) {
  const has = PROVIDERS.filter((p) => agents?.data?.[p.id] !== undefined)
  return (
    <li className="flex flex-col gap-3 px-5 py-4" data-host={id}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <HostMark os={os} state={online ? 'online' : 'offline'} className="size-6" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{name}</div>
          <div className="text-xs text-muted-foreground">{[systemName(os), ...(note ? [note] : []), ...(build ? [versionOf(build)] : online ? ['its helper doesn’t say its version'] : [])].join(' · ')}</div>
        </div>
        {children && <div className="flex items-center gap-2.5 max-sm:w-full max-sm:justify-between">{children}</div>}
      </div>
      {!online && why && <p className="text-xs text-muted-foreground">{why}</p>}
      {failed && (
        <p className="text-xs wrap-anywhere text-level-error" role="alert">
          The update didn’t work: {failed}
        </p>
      )}
      {online && (
        <div className="flex flex-wrap gap-2 sm:pl-10" data-testid="agent-versions">
          {has.map(({ id: agent, name: called, Mark }) => (
            <span key={agent} className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs">
              <Mark className="size-3.5" label={null} />
              {called}
              <span className="font-mono text-muted-foreground tabular-nums">{agents?.data?.[agent] ?? 'version unknown'}</span>
            </span>
          ))}
          {agents?.isPending && <Skeleton className="h-6.5 w-64" />}
          {agents?.isError && <span className="text-xs text-muted-foreground">Which agents it has shows after an update.</span>}
          {agents?.data && has.length === 0 && <span className="text-xs text-muted-foreground">No coding agents found.</span>}
        </div>
      )}
    </li>
  )
}
