import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Check, LoaderCircle } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { BrandMark } from '@/components/brand-mark'
import { CopyButton } from '@/components/copy-button'
import { HostMark, systemName } from '@/components/host-mark'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { PROVIDERS, providerOf } from '@/features/host-sessions/providers'
import type { AgentId } from '@/host-sessions/arrange'
import type { AgentUpdates, AgentVersions, HealthResponse, OtherHost } from '@/host-sessions/protocol'
import { hostsApi } from '@/host-sessions/session-api'
import { useHosts } from '@/host-sessions/use-hosts'
import { Facts, Group, Mono, Row } from './row'

const nameOf = (agent: AgentId) => providerOf(agent).name
const updatesOf = (host: string) => ({ queryKey: ['host-agents', host, 'updates'], queryFn: () => hostsApi.agentUpdates(host || undefined), retry: false })

/** How many updates there are, of the agents and of SparkMan on other machines; null until that is known. */
export function useUpdateCount(): number | null {
  const { hosts, known } = useHosts()
  const online = hosts.filter((h) => h.online)
  const updates = useQueries({ queries: ['', ...online.map((h) => h.id)].map(updatesOf) })
  if (!known || updates.some((u) => u.isPending)) return null
  return updates.reduce((n, u) => n + Object.values(u.data ?? {}).filter((a) => a.latest && !a.updating).length, online.filter((h) => h.outdated && !h.updating).length)
}

/** Asks where the new versions come from, for every machine. */
export function LookForUpdates() {
  const qc = useQueryClient()
  const { hosts } = useHosts()
  const look = useMutation({
    mutationFn: () => Promise.all(['', ...hosts.filter((h) => h.online).map((h) => h.id)].map(async (host) => {
      // an older helper can't say it
      const now = await hostsApi.agentUpdates(host || undefined, true).catch((e: Error) => { if (!host) throw e })
      if (now) qc.setQueryData(updatesOf(host).queryKey, now)
    })),
    onError: (e) => toast.error(e.message),
  })
  return (
    <Button size="sm" variant="ghost" className="text-muted-foreground max-md:h-9" disabled={look.isPending} onClick={() => look.mutate()}>
      {look.isPending ? 'Looking…' : 'Look for updates'}
    </Button>
  )
}

/** The machines whose agents SparkCode shows: what runs on them, and updates of that. */
export function SparkCode() {
  const here = useQuery({ queryKey: ['host'], queryFn: hostsApi.here, retry: false })
  const { hosts } = useHosts()
  const versions = useQueries({
    queries: [undefined, ...hosts].map((h) => ({ queryKey: ['host-agents', h?.id ?? '', h?.build?.code ?? ''], queryFn: () => hostsApi.agents(h?.id), retry: false, enabled: h === undefined || h.online })),
  })
  const health = useQueries({ queries: PROVIDERS.map((p) => ({ queryKey: [p.id, 'health'], queryFn: p.api.health, retry: false })) })
  /** the agents that don't work here, and why */
  const broken = Object.fromEntries(PROVIDERS.flatMap((p, i) => (health[i].error ? [[p.id, health[i].error.message]] : []))) as Partial<Record<AgentId, string>>
  const known: HealthResponse | undefined = health.find((h) => h.data)?.data
  return (
    <>
      <div className="flex flex-col gap-5" data-testid="settings-sparkcode-hosts">
        {here.data ? (
          <Machine id="" name={here.data.name} os={here.data.os} online note="this machine" agents={versions[0]} broken={broken} />
        ) : (
          <Skeleton className="h-64" />
        )}
        {hosts.map((h, i) => <Machine key={h.id} id={h.id} name={h.name} os={h.os} online={h.online} helper={h} ours={here.data?.build?.commit} agents={versions[i + 1]} />)}
      </div>
      <Group title="Add a machine" foot="Run it on SparkMan’s own host. It puts a helper on the machine, and its agents show up in SparkCode.">
        <Row label={<Mono>pnpm hosts:add &lt;ssh target&gt;</Mono>}>
          <CopyButton value="pnpm hosts:add " />
        </Row>
      </Group>
      {known && (
        <Group title="Good to know" foot="Set in sparkman.env on the host. Sessions that are open keep their agent’s version until they are restarted." bare>
          <Facts
            facts={[
              ['New sessions start in', <Mono>{known.defaultCwd}</Mono>],
              ['Modes that never ask', known.allowBypass ? <span className="text-level-warn">Allowed</span> : 'Not allowed'],
            ]}
          />
        </Group>
      )}
    </>
  )
}

interface MachineProps {
  id: string
  name: string
  os: string
  online: boolean
  note?: string
  /** SparkMan on another machine, and what this one runs */
  helper?: OtherHost
  ours?: string
  agents: { data?: AgentVersions; isPending: boolean; isError: boolean }
  broken?: Partial<Record<AgentId, string>>
}

const LINE = 'grid min-h-13 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-3.5 px-4 py-2 md:min-h-11 md:grid-cols-[1.125rem_8.5rem_minmax(0,1fr)_auto] md:px-5 md:py-1.5'

/** One program on a machine: which version it has, and which it can have. */
function Program({ mark, name, version, latest, failed, trouble, state, ...rest }: { mark: ReactNode; name: string; version: string; latest?: string; failed?: string; /** it doesn't work */ trouble?: string; state: ReactNode; 'data-agent'?: string; 'data-testid'?: string }) {
  return (
    <li className={LINE} {...rest}>
      <span className="grid place-items-center max-md:row-span-2">{mark}</span>
      <span className="max-md:self-end md:text-[13px]">{name}</span>
      <span className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground tabular-nums max-md:col-start-2 max-md:row-start-2 max-md:self-start">
        {version}
        {latest && (
          <>
            <ArrowRight className="size-3" aria-label="can become" />
            <span className="text-foreground">{latest}</span>
          </>
        )}
      </span>
      <span className="flex items-center justify-end text-xs text-muted-foreground max-md:col-start-3 max-md:row-span-2 max-md:row-start-1">{state}</span>
      {(failed ?? trouble) && (
        <p className="col-start-2 -col-end-1 pt-0.5 pb-1 text-xs wrap-anywhere text-level-error" role="alert">
          {failed ? `The update didn’t work: ${failed}` : `It doesn’t work: ${trouble}`}
        </p>
      )}
    </li>
  )
}

const Updating = () => (
  <span className="flex items-center gap-1.5">
    <LoaderCircle className="size-3 animate-spin" />
    Updating…
  </span>
)
const UpToDate = () => (
  <span className="flex items-center gap-1.5">
    <Check className="size-3.5 text-brand" />
    Up to date
  </span>
)

/** Before an update cuts something off: what that is. */
function Cuts({ busy, title, body, pending, onClose, onGo }: { busy: string[] | null; title: string; body: string; pending: boolean; onClose: () => void; onGo: () => void }) {
  return (
    <Dialog open={busy !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title} is in the middle of something</DialogTitle>
          <DialogDescription>{body} That stops these replies; the conversations stay, and you can go on with them afterwards.</DialogDescription>
        </DialogHeader>
        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-lg border px-3 py-2 text-sm">
          {busy?.map((t, i) => <li key={i} className="truncate">{t}</li>)}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Not now</Button>
          <Button disabled={pending} onClick={onGo}>Update anyway</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** SparkMan itself on another machine: it copies this one's code there and restarts it. */
function Helper({ host, ours }: { host: OtherHost; ours?: string }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string[] | null>(null)
  const update = useMutation({
    mutationFn: (force: boolean) => hostsApi.update(host.id, force),
    onSuccess: (said) => {
      setBusy('busy' in said ? said.busy : null)
      return qc.invalidateQueries({ queryKey: ['hosts'] })
    },
    onError: (err) => toast.error(err.message),
  })
  const theirs = host.build?.commit
  const ready = host.outdated === true && !host.updating
  return (
    <>
      <Program
        data-testid="helper"
        mark={<BrandMark className="h-4 w-5" />}
        name="SparkMan"
        version={theirs ?? 'version unknown'}
        latest={ready && ours !== theirs ? ours : undefined}
        failed={host.updating ? undefined : host.updateFailed}
        state={host.updating ? <Updating /> : ready ? (
          <Button size="sm" variant="outline" className="h-7 text-foreground max-md:h-9" aria-label={`Update SparkMan on ${host.name}`} disabled={update.isPending} onClick={() => update.mutate(false)}>
            Update
          </Button>
        ) : <UpToDate />}
      />
      <Cuts busy={busy} title={host.name} body="An update restarts SparkMan there." pending={update.isPending} onClose={() => setBusy(null)} onGo={() => update.mutate(true)} />
    </>
  )
}

function Machine({ id, name, os, online, note, helper, ours, agents, broken = {} }: MachineProps) {
  const qc = useQueryClient()
  const at = id || undefined
  const updates = useQuery({
    ...updatesOf(id),
    // an older helper can't say it
    enabled: online && agents.data !== undefined,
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
      await qc.invalidateQueries({ queryKey: ['host-agents', id] })
      setAsked((now) => now.filter((a) => a !== agent))
    }
  }
  const all: AgentUpdates = updates.data ?? {}
  // one that is over changes the versions, also when it was started elsewhere
  const over = Object.entries(all).map(([agent, u]) => `${agent} ${u.was ?? ''}`).join()
  useEffect(() => void qc.invalidateQueries({ queryKey: ['host-agents', id] }), [qc, id, over])
  const has = PROVIDERS.filter((p) => agents.data?.[p.id] !== undefined)
  const updating = (agent: AgentId) => all[agent]?.updating === true || asked.includes(agent)
  const ready = has.filter((p) => all[p.id]?.latest && !updating(p.id))

  return (
    <Card className="gap-0 divide-y overflow-hidden py-0" data-host={id}>
      <div className="flex items-center gap-3.5 px-4 py-3.5 md:px-5">
        <HostMark os={os} state={online ? 'online' : 'offline'} className="size-6" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold md:text-[15px]">{name}</div>
          <div className="text-[13px] text-muted-foreground md:text-xs">{[systemName(os), ...(note ? [note] : [])].join(', ')}</div>
        </div>
        {!online && <Badge variant="outline" className="text-muted-foreground">offline</Badge>}
        {online && ready.length > 1 && (
          <Button size="sm" className="max-md:h-9" onClick={() => void Promise.all(ready.map((p) => update(p.id)))}>
            Update {ready.length} agents
          </Button>
        )}
      </div>
      {!online && helper?.why && <p className="px-4 py-3 text-[13px] text-muted-foreground md:px-5 md:text-xs">{helper.why}</p>}
      {online && (
        <ul className="divide-y" data-testid="agent-versions">
          {helper && <Helper host={helper} ours={ours} />}
          {agents.isPending ? (
            <li className="p-4"><Skeleton className="h-24" /></li>
          ) : agents.isError || has.length === 0 ? (
            <li className="px-4 py-3 text-[13px] text-muted-foreground md:px-5 md:text-xs">{agents.isError ? 'Which agents it has shows after an update.' : 'No coding agents found.'}</li>
          ) : (
            has.map(({ id: agent, name: called, Mark }) => {
              const { latest, unknown, failed, was } = all[agent] ?? {}
              return (
                <Program
                  key={agent}
                  data-agent={agent}
                  mark={<Mark className="size-5 md:size-4.5" label={null} />}
                  name={called}
                  version={agents.data?.[agent] ?? 'version unknown'}
                  latest={latest}
                  failed={updating(agent) ? undefined : failed}
                  trouble={broken[agent]}
                  state={updating(agent) ? (
                    <Updating />
                  ) : latest ? (
                    <Button size="sm" variant="outline" className="h-7 text-foreground max-md:h-9" aria-label={`Update ${called} on ${name}`} onClick={() => void update(agent)}>
                      Update
                    </Button>
                  ) : was ? (
                    <span className="text-brand">updated from {was}</span>
                  ) : unknown ? (
                    <span title={unknown}>couldn’t look for a newer one</span>
                  ) : updates.data ? (
                    <UpToDate />
                  ) : null}
                />
              )
            })
          )}
        </ul>
      )}
      <Cuts
        busy={cuts?.busy ?? null}
        title={cuts ? nameOf(cuts.agent) : ''}
        body={`Its sessions on ${name} share one service, and an update restarts it.`}
        pending={cuts !== null && updating(cuts.agent)}
        onClose={() => setCuts(null)}
        onGo={() => cuts && void update(cuts.agent, true)}
      />
    </Card>
  )
}
