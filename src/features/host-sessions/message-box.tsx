import { useMutation } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { TakenBack } from '@/host-sessions/protocol'
import { useProvider } from './providers'
import type { Attachments } from './use-attachments'

/** The message box on screen, for what writes into it from elsewhere on the page. */
export interface MessageBox {
  text: () => string
  /** where the cursor is */
  insert: (text: string) => void
  /** below what stands there by now, with room for an answer */
  quote: (text: string) => void
  /** before what stands there by now; false when the box is gone */
  putBack: (text: string) => boolean
}

const Context = createContext<{ box: MessageBox | null; register: (box: MessageBox | null) => void }>({ box: null, register: () => undefined })

/** Around one conversation; `onBox` tells the page about its box. */
export function MessageBoxProvider({ onBox, children }: { onBox?: (box: MessageBox | null) => void; children: ReactNode }) {
  const [box, register] = useState<MessageBox | null>(null)
  useEffect(() => {
    onBox?.(box)
    return () => onBox?.(null)
  }, [onBox, box])
  return <Context.Provider value={useMemo(() => ({ box, register }), [box])}>{children}</Context.Provider>
}

export const useMessageBox = () => useContext(Context)

/** Puts the messages that wait back into the box, with what came with them. */
export function useTakeBack(sessionId: string, attachments: Attachments, take: () => Promise<TakenBack>) {
  const { api } = useProvider()
  const { box } = useMessageBox()
  return useMutation({
    mutationFn: async () => {
      const { text, files } = await take()
      // first of all what somebody wrote: from here on it is nowhere else
      if (!box?.putBack(text) && text) {
        toast('Taken back after you had left the session', { description: text, duration: Infinity, closeButton: true, action: { label: 'Copy', onClick: () => void navigator.clipboard.writeText(text) } })
      }
      const lost: string[] = []
      const got = await Promise.all(
        files.map(async (name) => {
          const data = await fetch(api.fileUrl(sessionId, name)).then((r) => (r.ok ? r.blob() : null), () => null)
          if (!data) lost.push(name)
          return data ? [new File([data], name, { type: data.type })] : []
        }),
      )
      if (got.flat().length > 0) attachments.add(got.flat())
      if (lost.length > 0) toast.error(`Attach ${lost.join(', ')} again: it couldn’t be read back.`)
    },
    onError: (e: Error) => toast.error(e.message),
  })
}
