import { useEffect, useMemo, useState } from 'react'
import type { SessionApi } from './session-api'
import type { EventEnvelope, SessionDetail, SessionSummary } from './protocol'
import { initialView, reduceEvent, type SessionView } from './reduce-events'

export type SessionLoad =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; view: SessionView; connection: 'live' | 'reconnecting' | 'closed' }

/** Where a conversation comes from: what it says so far, and a stream of what it says next. */
interface Source {
  load: () => Promise<SessionDetail>
  streamUrl: (after: number) => string
}

/** Load a conversation, then follow its live SSE stream. */
function useConversation(source: Source): { load: SessionLoad; reconnect: () => void } {
  const [load, setLoad] = useState<SessionLoad>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    let stream: EventSource | null = null
    setLoad({ status: 'loading' })
    source
      .load()
      .then((detail) => {
        if (cancelled) return
        const view = detail.events.reduce(reduceEvent, initialView(detail.session))
        setLoad({ status: 'ready', view, connection: 'live' })
        const es = new EventSource(source.streamUrl(view.lastSeq))
        stream = es
        const setConnection = (connection: 'live' | 'reconnecting' | 'closed') =>
          setLoad((prev) => (prev.status === 'ready' && prev.connection !== connection ? { ...prev, connection } : prev))
        es.onopen = () => setConnection('live')
        // EventSource retries on its own; CLOSED means it gave up (e.g. 403/404) and needs a manual retry
        es.onerror = () => setConnection(es.readyState === EventSource.CLOSED ? 'closed' : 'reconnecting')
        es.onmessage = (m) => {
          const env = JSON.parse(m.data as string) as EventEnvelope
          setLoad((prev) => (prev.status === 'ready' ? { ...prev, view: reduceEvent(prev.view, env), connection: 'live' } : prev))
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoad({ status: 'error', message: err instanceof Error ? err.message : String(err) })
      })
    return () => {
      cancelled = true
      stream?.close()
    }
  }, [source, attempt])

  return { load, reconnect: () => setAttempt((a) => a + 1) }
}

/** A session that runs in SparkMan. */
export function useHostSession(api: SessionApi, id: string) {
  return useConversation(useMemo(() => ({ load: () => api.getSession(id), streamUrl: (after: number) => api.streamUrl(id, after) }), [api, id]))
}

/** What a session in a terminal says, or a subagent of any session, read from Claude Code's transcript. */
export function useTranscript(api: SessionApi, id: string, cwd: string, agent?: string) {
  return useConversation(
    useMemo(() => {
      const session: SessionSummary = { id, title: '', cwd, model: null, mode: 'default', state: 'idle', createdAt: 0, updatedAt: 0, costUsd: 0, showThinking: true, options: {} }
      return { load: async () => ({ session, events: (await api.transcript(id, agent)).events }), streamUrl: (after: number) => api.transcriptStreamUrl(id, agent, after) }
    }, [api, id, cwd, agent]),
  )
}
