import type { Attachment } from './attachments'

/** What somebody has written in a conversation and not sent yet. */
export interface Draft {
  text: string
  items: Attachment[]
}

const NOTHING: Draft = { text: '', items: [] }
const KEY = 'sparkman.draft.'
const KEEP_MS = 30 * 24 * 3_600_000

/** The text is also in the browser's storage, for after a reload or a closed window. Files are too large for that. */
const drafts = new Map<string, Draft>()
const watching = new Set<() => void>()

const read = (saved: string | null): { text: string; at: number } => {
  try {
    const { text, at } = JSON.parse(saved ?? '{}') as { text?: unknown; at?: unknown }
    return { text: typeof text === 'string' ? text : '', at: typeof at === 'number' ? at : 0 }
  } catch {
    return { text: '', at: 0 }
  }
}

export function draftOf(id: string): Draft {
  const known = drafts.get(id)
  if (known) return known
  let text = ''
  try {
    text = read(localStorage.getItem(KEY + id)).text
  } catch {
    // storage is blocked: it is kept for as long as the page is open
  }
  const draft = text ? { text, items: [] } : NOTHING
  drafts.set(id, draft)
  return draft
}

function put(id: string, draft: Draft) {
  drafts.set(id, draft)
  for (const changed of watching) changed()
}

export function changeDraft(id: string, change: (now: Draft) => Partial<Draft>): void {
  const now = draftOf(id)
  const next = { ...now, ...change(now) }
  if (next.text !== now.text) {
    try {
      if (next.text.trim()) localStorage.setItem(KEY + id, JSON.stringify({ text: next.text, at: Date.now() }))
      else localStorage.removeItem(KEY + id)
    } catch {
      // blocked or full, as above
    }
  }
  put(id, next)
}

/** Before what was written there since. */
export const putBack = (id: string, { text, items }: Draft): void =>
  changeDraft(id, (now) => ({ text: [text, now.text].filter((t) => t.trim()).join('\n'), items: [...items, ...now.items] }))

/** The same message box goes on with another conversation. */
export function moveDraft(from: string, to: string): void {
  const draft = draftOf(from)
  if (!draft.text && draft.items.length === 0) return
  changeDraft(from, () => NOTHING)
  putBack(to, draft)
}

export function watchDrafts(changed: () => void): () => void {
  watching.add(changed)
  return () => watching.delete(changed)
}

/** Those nobody came back to in a month; all of them when somebody signs out. */
export function forgetDrafts(before = Date.now() - KEEP_MS): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(KEY) && read(localStorage.getItem(key)).at < before) localStorage.removeItem(key)
    }
  } catch {
    // storage is blocked: there are none
  }
}

// one conversation, one draft: also in another tab
if (typeof window !== 'undefined') {
  window.addEventListener('storage', ({ key, newValue }) => {
    if (!key?.startsWith(KEY)) return
    const id = key.slice(KEY.length)
    put(id, { ...draftOf(id), text: read(newValue).text })
  })
}
