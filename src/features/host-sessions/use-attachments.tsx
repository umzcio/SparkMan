import { useCallback, useRef, useState, type DragEvent } from 'react'
import { toast } from 'sonner'
import { readAttachments, type Attachment } from '@/host-sessions/attachments'

export interface Attachments {
  items: Attachment[]
  /** files are held over the chat */
  dragging: boolean
  add: (files: Iterable<File>) => void
  remove: (id: string) => void
  clear: () => void
  /** back into the message: it couldn't be sent */
  putBack: (items: Attachment[]) => void
  /** for the element files can be dropped on */
  drop: { onDragEnter: (e: DragEvent) => void; onDragOver: (e: DragEvent) => void; onDragLeave: (e: DragEvent) => void; onDrop: (e: DragEvent) => void }
}

const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')

/** The pictures and files of the message being written: picked, pasted, or dropped on the chat. */
export function useAttachments(): Attachments {
  const [items, setItems] = useState<Attachment[]>([])
  const [dragging, setDragging] = useState(false)
  // entering a child fires before leaving its parent: only the count says whether the pointer is still over the chat
  const depth = useRef(0)
  const count = useRef(0)
  count.current = items.length

  const add = useCallback((files: Iterable<File>) => {
    void readAttachments([...files], count.current, (m) => toast.error(m)).then((read) => setItems((cur) => [...cur, ...read]))
  }, [])

  return {
    items,
    dragging,
    add,
    remove: (id) => setItems((cur) => cur.filter((i) => i.id !== id)),
    clear: () => setItems([]),
    putBack: (back) => setItems((cur) => [...back, ...cur]),
    drop: {
      onDragEnter: (e) => {
        if (!hasFiles(e)) return
        depth.current += 1
        setDragging(true)
      },
      onDragOver: (e) => {
        if (hasFiles(e)) e.preventDefault()
      },
      onDragLeave: (e) => {
        if (!hasFiles(e)) return
        depth.current = Math.max(0, depth.current - 1)
        if (depth.current === 0) setDragging(false)
      },
      onDrop: (e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        depth.current = 0
        setDragging(false)
        add(e.dataTransfer.files)
      },
    },
  }
}
