import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { HostMark, systemName } from '@/components/host-mark'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { PROVIDERS, providerOf } from '@/features/host-sessions/providers'
import type { AgentId } from '@/host-sessions/arrange'
import type { AgentUpdates, AgentVersions, Build, OtherHost } from '@/host-sessions/protocol'
import { hostsApi } from '@/host-sessions/session-api'
import { useHosts } from '@/host-sessions/use-hosts'
import { Group } from './row'

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const versionOf = ({ commit, date }: Build) => [commit ? `SparkMan ${commit}` : 'SparkMan', ...(date ? [day(date)] : [])].join(' · ')

const nameOf = (agent: AgentId) => providerOf(agent).name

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
        {known && hosts.length === 0 ? 'Other machines can be here, too. ' : 'An update copies this SparkMan’s code to the host and restarts the helper there. Sessions in tmux go on. The agents’ own programs have updates of their own. Sessions that are open keep their version until they are restarted. '}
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

/** The agents on a machine: which versions they have, and updates of them. */
function Agents({ host, name, versions }: { /** '': this one */ host: string; name: string; versions: NonNullable<HostProps['agents']> }) {
  const qc = useQueryClient()
  const at = host || undefined
  const key = ['host-agents', host, 'updates']
  const updates = useQuery({
    queryKey: key,
    queryFn: () => hostsApi.agentUpdates(at),
    // an older helper can't say it
    enabled: versions.data !== undefined,
    retry: false,
    refetchInterval: (q) => (Object.values(q.state.data ?? {}).some((u) => u.updating) ? 1000 : false),
  })
  const [cuts, setCuts] = useState<{ agent: AgentId; busy: string[] } | null>(null)
  const [asked, setAsked] = useState<AgentId[]>([])
  const update = async (agent: AgentId, force = false) => {
    setAsked((now) => [...now, agent])
    try {
      const said = await hostsApi.updateAgent(at, agent, force)
      // the answer of another one, updated at the same time, doesn't take its question away
      setCuts((now) => ('busy' in said ? { agent, busy: said.busy } : now?.agent === agent ? null : now))
    } catch (err) {
      // what is written beside it stays longer, when there is something
      toast.error(`${nameOf(agent)} on ${name}: ${(err as Error).message}`)
    } finally {
      await qc.invalidateQueries({ queryKey: ['host-agents', host] })
      setAsked((now) => now.filter((a) => a !== agent))
    }
  }
  const all: AgentUpdates = updates.data ?? {}
  // one that is over changes the versions, also when it was started elsewhere
  const over = Object.entries(all).map(([agent, u]) => `${agent} ${u.was ?? ''}`).join()
  useEffect(() => void qc.invalidateQueries({ queryKey: ['host-agents', host] }), [qc, host, over])
  const has = PROVIDERS.filter((p) => versions.data?.[p.id] !== undefined)
  const updating = (agent: AgentId) => all[agent]?.updating === true || asked.includes(agent)
  const ready = has.filter((p) => all[p.id]?.latest && !updating(p.id))
  const fresh = useMutation({
    mutationFn: () => hostsApi.agentUpdates(at, true),
    onSuccess: (now) => qc.setQueryData(key, now),
    onError: (e) => toast.error(e.message),
  })
  if (versions.isPending) return <Skeleton className="h-24 sm:ml-10" />
  if (versions.isError) return <span className="text-xs text-muted-foreground sm:pl-10">Which agents it has shows after an update.</span>
  if (has.length === 0) return <span className="text-xs text-muted-foreground sm:pl-10">No coding agents found.</span>
  return (
    <div className="flex flex-col gap-2 sm:pl-10" data-testid="agent-versions">
      <ul className="divide-y rounded-lg border">
        {has.map(({ id: agent, name: called, Mark }) => {
          const { latest, unknown, failed, was } = all[agent] ?? {}
          const version = versions.data?.[agent]
          return (
            <li key={agent} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-[13px]" data-agent={agent}>
              <Mark className="size-4 shrink-0" label={null} />
              <span className="flex min-w-0 flex-col sm:flex-row sm:items-center">
                <span className="sm:w-27">{called}</span>
                <span className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground tabular-nums">
                  {version ?? 'version unknown'}
                  {latest && (
                    <>
                      <ArrowRight className="size-3" aria-label="can become" />
                      <span className="text-foreground">{latest}</span>
                    </>
                  )}
                </span>
              </span>
              <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                {updating(agent) ? (
                  <span className="flex items-center gap-1.5">
                    <LoaderCircle className="size-3 animate-spin" />
                    Updating…
                  </span>
                ) : latest ? (
                  <Button size="sm" variant="outline" className="h-7 max-md:h-9" aria-label={`Update ${called} on ${name}`} onClick={() => void update(agent)}>
                    Update
                  </Button>
                ) : was ? (
                  <span className="text-brand">updated from {was}</span>
                ) : unknown ? (
                  <span title={unknown}>couldn’t look for a newer one</span>
                ) : updates.data ? (
                  'up to date'
                ) : null}
              </span>
              {failed && !updating(agent) && (
                <p className="basis-full pb-1 pl-7 text-xs wrap-anywhere text-level-error" role="alert">
                  The update didn’t work: {failed}
                </p>
              )}
            </li>
          )
        })}
      </ul>
      {!updates.isError && (
        <div className="flex items-center gap-2">
          {ready.length > 1 && (
            <Button size="sm" variant="outline" className="h-7 max-md:h-9" onClick={() => void Promise.all(ready.map((p) => update(p.id)))}>
              Update all {ready.length}
            </Button>
          )}
          <Button size="sm" variant="ghost" className="h-7 text-muted-foreground max-md:h-9" disabled={fresh.isPending || updates.isPending} onClick={() => fresh.mutate()}>
            {fresh.isPending ? 'Looking…' : 'Look for updates'}
          </Button>
        </div>
      )}
      <Dialog open={cuts !== null} onOpenChange={(open) => !open && setCuts(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{cuts && nameOf(cuts.agent)} is in the middle of something</DialogTitle>
            <DialogDescription>Its sessions on {name} share one service, and an update restarts it. That stops these replies; the conversations stay, and you can go on with them afterwards.</DialogDescription>
          </DialogHeader>
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-lg border px-3 py-2 text-sm">
            {cuts?.busy.map((title, i) => <li key={i} className="truncate">{title}</li>)}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCuts(null)}>Not now</Button>
            <Button disabled={cuts !== null && updating(cuts.agent)} onClick={() => cuts && void update(cuts.agent, true)}>Update anyway</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function Host({ id, name, os, online, note, build, why, failed, agents, children }: HostProps) {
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
      {online && agents && <Agents host={id} name={name} versions={agents} />}
    </li>
  )
}
