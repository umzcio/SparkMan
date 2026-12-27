import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import type { AgentId, Row } from '@/host-sessions/arrange'
import type { Listed, MarksBody } from '@/host-sessions/protocol'
import { providerOf } from './providers'

type Known = Listed & { id: string; title: string }

/** Changes what the lists say about a session, until the host is asked again. */
function usePatch() {
  const qc = useQueryClient()
  const lists = (agent: AgentId): QueryKey[] => [[agent, 'sessions'], [agent, 'terminals'], [agent, 'past']]
  return {
    patch: (agent: AgentId, session: string, change: Partial<Known>) => {
      for (const queryKey of lists(agent))
        qc.setQueriesData<Known[]>({ queryKey, predicate: (q) => q.queryKey.length === 2 || q.queryKey[1] === 'past' }, (all) => (Array.isArray(all) ? all.map((s) => (s.id === session ? { ...s, ...change } : s)) : all))
    },
    refresh: (agent: AgentId) => Promise.all(lists(agent).map((queryKey) => qc.invalidateQueries({ queryKey }))),
  }
}

/** Pins a session, puts it away, or gives it another name: the same on every device. */
export function useMarks() {
  const { patch, refresh } = usePatch()
  const settled = { onError: (e: Error) => void toast.error(e.message), onSettled: (_: unknown, __: unknown, { agent }: { agent: AgentId }) => refresh(agent) }
  const mark = useMutation({
    mutationFn: ({ agent, id, marks }: { agent: AgentId; id: string; marks: MarksBody }) => providerOf(agent).api.mark(id, marks),
    onMutate: ({ agent, id, marks: { pinned, hidden } }) => patch(agent, id, { ...(pinned === undefined ? {} : { pinned }), ...(hidden === undefined ? {} : { hidden }) }),
    ...settled,
  })
  const rename = useMutation({ mutationFn: ({ agent, id, title }: { agent: AgentId; id: string; title: string }) => providerOf(agent).api.rename(id, title), onSuccess: (_, { agent, id, title }) => patch(agent, id, { title }), ...settled })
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
      providerOf(agent).api.mark(id, { seen: true }).catch(() => undefined)
    },
  }
  // one that is still at it says something new all the time: that waits until it is done, or until somebody leaves
  const done = fresh.filter((r) => r.state !== 'working').map((r) => r.id).join()
  useEffect(() => {
    if (!done) return
    const read = () => document.hasFocus() && latest.current.fresh.filter((r) => done.split(',').includes(r.id)).forEach((r) => latest.current.read(r))
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [done])
  const there = onScreen.join()
  useEffect(() => {
    const before = there.split(',')
    return () => latest.current.fresh.filter((r) => r.state === 'working' && before.includes(r.id)).forEach((r) => latest.current.read(r))
  }, [there])
}
