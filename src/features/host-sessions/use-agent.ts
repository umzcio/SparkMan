import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { toRows, type Row } from '@/host-sessions/arrange'
import type { HealthResponse, PastSession, SessionSummary, TerminalSession } from '@/host-sessions/protocol'
import { usePast } from './past-panel'
import type { AgentProvider } from './providers'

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

export function useAgent(provider: AgentProvider): Agent {
  const { api, id, features } = provider
  const qc = useQueryClient()
  const health = useQuery({ queryKey: [id, 'health'], queryFn: api.health, retry: false })
  const here = health.isSuccess
  const own = useQuery({ queryKey: [id, 'sessions'], queryFn: api.listSessions, refetchInterval: 2500, enabled: here })
  const inTerminals = useQuery({ queryKey: [id, 'terminals'], queryFn: api.terminals, enabled: here && features.terminals, refetchInterval: 2500, retry: false })
  const terminals = inTerminals.data ?? NONE
  const known = here && (!features.terminals || !inTerminals.isPending)
  // a session that left its terminal may be one of ours now
  const open = terminals.map((t) => t.id).join()
  useEffect(() => void qc.invalidateQueries({ queryKey: [id, 'sessions'] }), [qc, id, open])
  const past = usePast(provider, features.terminals && known, `${open};${own.data?.map((s) => s.id).sort().join()}`)
  const rows = useMemo(() => toRows(id, terminals, own.data ?? [], past.data ?? []), [id, terminals, own.data, past.data])
  return {
    provider,
    health: health.data,
    missing: health.error?.message,
    sessions: own.data,
    terminals,
    known,
    past: { list: past.data, looking: features.terminals && (past.isPending || past.isPlaceholderData) },
    rows,
    settled: health.isError || (own.isFetched && known && !(features.terminals && past.isPending)),
  }
}
