import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import type { AgentId, Row } from '@/host-sessions/arrange'
import type { Listed, MarksBody } from '@/host-sessions/protocol'
import { whereIs } from '@/host-sessions/on-host'
import { hostsApi } from '@/host-sessions/session-api'
import { inFront } from '@/notices/phone'
import { providerOf, scopeOf } from './providers'

type Known = Listed & { id: string; title: string }

/** Where a session of the list is kept: its id there, whom to tell, and under what its list is known here. */
const placeOf = (agent: AgentId, session: string) => {
  const { host, id } = whereIs(session)
  return { id, api: host === undefined ? providerOf(agent).api : hostsApi.agent(host, agent), scope: scopeOf(agent, host) }
}

/** Changes what the lists say about a session, until the host is asked again. */
function usePatch() {
  const qc = useQueryClient()
  const lists = (scope: string): QueryKey[] => [[scope, 'sessions'], [scope, 'terminals'], [scope, 'past']]
  return {
    patch: (agent: AgentId, session: string, change: Partial<Known>) => {
      const { scope, id } = placeOf(agent, session)
      for (const queryKey of lists(scope))
        qc.setQueriesData<Known[]>({ queryKey, predicate: (q) => q.queryKey.length === 2 || q.queryKey[1] === 'past' }, (all) => (Array.isArray(all) ? all.map((s) => (s.id === id ? { ...s, ...change } : s)) : all))
    },
    refresh: (agent: AgentId, session: string) => Promise.all(lists(placeOf(agent, session).scope).map((queryKey) => qc.invalidateQueries({ queryKey }))),
  }
}

/** Pins a session, puts it away, or gives it another name: the same on every device. */
export function useMarks() {
  const { patch, refresh } = usePatch()
  const settled = { onError: (e: Error) => void toast.error(e.message), onSettled: (_: unknown, __: unknown, { agent, id }: { agent: AgentId; id: string }) => refresh(agent, id) }
  const mark = useMutation({
    mutationFn: ({ agent, id, marks }: { agent: AgentId; id: string; marks: MarksBody }) => (({ api, id: its }) => api.mark(its, marks))(placeOf(agent, id)),
    onMutate: ({ agent, id, marks: { pinned, hidden } }) => patch(agent, id, { ...(pinned === undefined ? {} : { pinned }), ...(hidden === undefined ? {} : { hidden }) }),
    ...settled,
  })
  const rename = useMutation({ mutationFn: ({ agent, id, title }: { agent: AgentId; id: string; title: string }) => (({ api, id: its }) => api.rename(its, title))(placeOf(agent, id)), onSuccess: (_, { agent, id, title }) => patch(agent, id, { title }), ...settled })
  return { mark: mark.mutate, rename: rename.mutate, /** on its way to the host */ naming: rename.isPending ? rename.variables : null }
}

/** Whoever has a session on screen, and the window in front, has read what it said. */
export function useSeen(rows: Row[], onScreen: string[]): void {
  const { patch } = usePatch()
  const fresh = rows.filter((r) => r.unread && onScreen.includes(r.id))
  const latest = useRef<{ fresh: Row[]; read: (row: Row) => void }>({ fresh, read: () => undefined })
  latest.current = {
    fresh,
    read: ({ agent, id }) => {
      patch(agent, id, { unread: false })
      // nobody has to know: it is marked at the next look
      const its = placeOf(agent, id)
      its.api.mark(its.id, { seen: true }).catch(() => undefined)
    },
  }
  // one that is still at it says something new all the time: that waits until it is done, or until somebody leaves. What only
  // runs in the background says nothing
  const done = fresh.filter((r) => !r.busy).map((r) => r.id).join()
  useEffect(() => {
    if (!done) return
    const read = () => inFront() && latest.current.fresh.filter((r) => done.split(',').includes(r.id)).forEach((r) => latest.current.read(r))
    read()
    window.addEventListener('focus', read)
    document.addEventListener('visibilitychange', read)
    return () => {
      window.removeEventListener('focus', read)
      document.removeEventListener('visibilitychange', read)
    }
  }, [done])
  const there = onScreen.join()
  useEffect(() => {
    const before = there.split(',')
    return () => latest.current.fresh.filter((r) => r.busy && before.includes(r.id)).forEach((r) => latest.current.read(r))
  }, [there])
}
