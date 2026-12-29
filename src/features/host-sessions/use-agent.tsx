import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { toRows, type Row } from '@/host-sessions/arrange'
import type { HealthResponse, OtherHost, PastSession, SessionSummary, TerminalSession } from '@/host-sessions/protocol'
import { usePast } from './past-panel'
import { PROVIDERS, providerOn, type AgentProvider } from './providers'

/** What the page knows about one agent and its sessions. */
export interface Agent {
  provider: AgentProvider
  /** none until the host has said that it is there */
  health?: HealthResponse
  /** why it can't be used on this host */
  missing?: string
  sessions?: SessionSummary[]
  terminals: TerminalSession[]
  /** the host has said which there are in terminals */
  known: boolean
  past: { list?: PastSession[]; /** what is there is out of date, or nothing yet */ looking: boolean }
  rows: Row[]
  /** nothing more is on its way: it isn't there, or its sessions are */
  settled: boolean
}

const NONE: TerminalSession[] = []

/** `host`: the other machine it is on. While that one is away, what was known last stays. */
export function useAgent(provider: AgentProvider, host?: OtherHost): Agent {
  const { api, id, scope, features } = provider
  const online = host?.online ?? true
  const qc = useQueryClient()
  const health = useQuery({ queryKey: [scope, 'health'], queryFn: api.health, retry: false, enabled: online })
  const here = online && health.isSuccess
  const own = useQuery({ queryKey: [scope, 'sessions'], queryFn: api.listSessions, refetchInterval: 2500, enabled: here })
  const inTerminals = useQuery({ queryKey: [scope, 'terminals'], queryFn: api.terminals, enabled: here && features.terminals, refetchInterval: 2500, retry: false })
  const terminals = inTerminals.data ?? NONE
  const known = here && (!features.terminals || !inTerminals.isPending)
  // a session that left its terminal may be one of ours now
  const open = terminals.map((t) => t.id).join()
  useEffect(() => void qc.invalidateQueries({ queryKey: [scope, 'sessions'] }), [qc, scope, open])
  const past = usePast(provider, features.terminals && known, `${open};${own.data?.map((s) => s.id).sort().join()}`)
  const rows = useMemo(() => toRows(id, terminals, own.data ?? [], past.data ?? [], host), [id, terminals, own.data, past.data, host])
  const missing = health.error?.message
  const looking = features.terminals && (past.isPending || past.isPlaceholderData)
  const settled = health.isError || (own.isFetched && known && !(features.terminals && past.isPending))
  return useMemo(
    () => ({ provider, health: health.data, missing, sessions: own.data, terminals, known, past: { list: past.data, looking }, rows, settled }),
    [provider, health.data, missing, own.data, terminals, known, past.data, looking, rows, settled],
  )
}

type Tell = (scope: string, agent: Agent | null) => void

function Watch({ provider, host, tell }: { provider: AgentProvider; host: OtherHost; tell: Tell }) {
  const agent = useAgent(provider, host)
  const { scope } = provider
  // before anything is painted: the page would be a step behind
  useLayoutEffect(() => tell(scope, agent), [tell, scope, agent])
  useLayoutEffect(() => () => tell(scope, null), [tell, scope])
  return null
}

/** Follows the agents of other machines, however many there are; `watch` has to be on the page for that. */
export function useAgentsElsewhere(hosts: OtherHost[]) {
  const [all, setAll] = useState<Record<string, Agent>>({})
  const [tell] = useState(
    (): Tell => (scope, agent) =>
      setAll((now) => {
        const { [scope]: _, ...others } = now
        return agent ? { ...now, [scope]: agent } : others
      }),
  )
  const each = hosts.flatMap((host) => PROVIDERS.map((p) => ({ host, provider: providerOn(host, p.id) })))
  const agents = useMemo(() => hosts.flatMap((host) => PROVIDERS.flatMap((p) => all[providerOn(host, p.id).scope] ?? [])), [hosts, all])
  return { agents, watch: each.map(({ host, provider }) => <Watch key={provider.scope} provider={provider} host={host} tell={tell} />) }
}
