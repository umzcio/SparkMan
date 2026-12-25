import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import type { Row } from '@/host-sessions/arrange'
import type { Listed, MarksBody } from '@/host-sessions/protocol'
import { useProvider } from './providers'

type Known = Listed & { id: string; title: string }

/** Changes what the lists say about a session, until the host is asked again. */
function usePatch() {
  const qc = useQueryClient()
  const { id } = useProvider()
  const lists: QueryKey[] = [[id, 'sessions'], [id, 'terminals'], [id, 'past']]
  return {
    patch: (session: string, change: Partial<Known>) => {
      for (const queryKey of lists)
        qc.setQueriesData<Known[]>({ queryKey, predicate: (q) => q.queryKey.length === 2 || q.queryKey[1] === 'past' }, (all) => (Array.isArray(all) ? all.map((s) => (s.id === session ? { ...s, ...change } : s)) : all))
    },
    refresh: () => Promise.all(lists.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  }
}

/** Pins a session, puts it away, or gives it another name: the same on every device. */
export function useMarks() {
  const { api } = useProvider()
  const { patch, refresh } = usePatch()
  const settled = { onError: (e: Error) => void toast.error(e.message), onSettled: refresh }
  const mark = useMutation({
    mutationFn: ({ id, marks }: { id: string; marks: MarksBody }) => api.mark(id, marks),
    onMutate: ({ id, marks: { pinned, hidden } }) => patch(id, { ...(pinned === undefined ? {} : { pinned }), ...(hidden === undefined ? {} : { hidden }) }),
    ...settled,
  })
  const rename = useMutation({ mutationFn: ({ id, title }: { id: string; title: string }) => api.rename(id, title), onSuccess: (_, { id, title }) => patch(id, { title }), ...settled })
  return { mark: mark.mutate, rename: rename.mutate, /** on its way to the host */ naming: rename.isPending ? rename.variables : null }
}

/** Whoever has a session on screen, and the window in front, has read what it said. */
export function useSeen(rows: Row[], onScreen: string[]): void {
  const { api } = useProvider()
  const { patch } = usePatch()
  const fresh = rows.filter((r) => r.unread && onScreen.includes(r.id))
  const latest = useRef<{ fresh: Row[]; read: (id: string) => void }>({ fresh, read: () => undefined })
  latest.current = {
    fresh,
    read: (id) => {
      patch(id, { unread: false })
      // nobody has to know: it is marked at the next look
      api.mark(id, { seen: true }).catch(() => undefined)
    },
  }
  // one that is still at it says something new all the time: that waits until it is done, or until somebody leaves
  const done = fresh.filter((r) => r.state !== 'working').map((r) => r.id).join()
  useEffect(() => {
    if (!done) return
    const read = () => document.hasFocus() && done.split(',').forEach((id) => latest.current.read(id))
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [done])
  const there = onScreen.join()
  useEffect(() => {
    const before = there.split(',')
    return () => latest.current.fresh.filter((r) => r.state === 'working' && before.includes(r.id)).forEach((r) => latest.current.read(r.id))
  }, [there])
}
