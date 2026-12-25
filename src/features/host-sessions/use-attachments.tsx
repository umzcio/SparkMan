import { useCallback, useRef, useState, type DragEvent } from 'react'
import { toast } from 'sonner'
import { readAttachments, type Attachment } from '@/host-sessions/attachments'
import { changeDraft, draftOf } from '@/host-sessions/drafts'
import { useDraft } from './use-draft'

export interface Attachments {
  items: Attachment[]
  /** files are held over the chat */
  dragging: boolean
  add: (files: Iterable<File>) => void
  remove: (id: string) => void
  /** for the element files can be dropped on */
  drop: { onDragEnter: (e: DragEvent) => void; onDragOver: (e: DragEvent) => void; onDragLeave: (e: DragEvent) => void; onDrop: (e: DragEvent) => void }
}

const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')

/** The pictures and files of the message being written: picked, pasted, or dropped on the chat. */
export function useAttachments(sessionId: string): Attachments {
  const { items } = useDraft(sessionId)
  const [dragging, setDragging] = useState(false)
  // entering a child fires before leaving its parent: only the count says whether the pointer is still over the chat
  const depth = useRef(0)

  const add = useCallback((files: Iterable<File>) => {
    void readAttachments([...files], draftOf(sessionId).items.length, (m) => toast.error(m)).then((read) => changeDraft(sessionId, (now) => ({ items: [...now.items, ...read] })))
  }, [sessionId])

  return {
    items,
    dragging,
    add,
    remove: (id) => changeDraft(sessionId, (now) => ({ items: now.items.filter((i) => i.id !== id) })),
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
