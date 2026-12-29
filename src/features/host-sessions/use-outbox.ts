import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Attachment } from '@/host-sessions/attachments'
import type { SessionView } from '@/host-sessions/reduce-events'
import { asWritten, commandIn } from '@/host-sessions/shell'

/** A message on its way to the host. */
export interface Outgoing {
  id: number
  session: string
  text: string
  attached: Attachment[]
  /** the last thing in the conversation when it was sent */
  after: number
}

/** some messages never turn up as one, such as /clear */
const LINGER_MS = 4000

const squeeze = (s: string) => s.replace(/\s+/g, '')

export function hasArrived(o: Pick<Outgoing, 'text' | 'after'>, view: Pick<SessionView, 'items' | 'queued'> & Partial<Pick<SessionView, 'shell'>>): boolean {
  const text = squeeze(o.text)
  const command = commandIn(o.text)
  // a command that waits stands there without its mark
  if (command !== null && (view.shell?.command === command || view.queued.some((q) => squeeze(q) === squeeze(command)))) return true
  if (view.queued.some((q) => squeeze(q) === (text || 'Attachedfiles'))) return true
  // the latest are at the end
  for (let i = view.items.length - 1; i >= 0 && !(Number(view.items[i].key) <= o.after); i--) {
    const item = view.items[i]
    if (item.type === 'user' && squeeze(asWritten(item.text)) === text) return true
  }
  return false
}

/** Shows what was sent right away, until the conversation has it; and sends one after the other. */
export function useOutbox(session: string, view: SessionView | null, post: (text: string, attached: Attachment[]) => Promise<unknown>, first?: string) {
  const [out, setOut] = useState<Outgoing[]>([])
  const count = useRef(0)
  const turn = useRef<Promise<unknown>>(Promise.resolve())
  const after = view?.lastSeq ?? 0

  useEffect(() => {
    if (view) setOut((now) => (now.some((o) => hasArrived(o, view)) ? now.filter((o) => !hasArrived(o, view)) : now))
  }, [view])

  const send = useCallback(
    (text: string, attached: Attachment[]): Promise<unknown> => {
      const id = ++count.current
      const gone = () => setOut((now) => now.filter((o) => o.id !== id))
      setOut((now) => [...now, { id, session, text, attached, after }])
      const sent = turn.current.then(() => post(text, attached))
      turn.current = sent.catch(() => undefined)
      sent.then(() => setTimeout(gone, LINGER_MS), gone)
      return sent
    },
    [session, after, post],
  )

  const sending = useMemo(() => {
    // the host itself sends that one
    const all = first === undefined ? out : [{ id: 0, session, text: first, attached: [], after: 0 }, ...out]
    return all.filter((o) => o.session === session && !(view && hasArrived(o, view)))
  }, [out, session, view, first])
  return { sending, send, sent: out.at(-1)?.id ?? 0 }
}
