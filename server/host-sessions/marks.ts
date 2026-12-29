import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Listed, MarksBody } from '../../src/host-sessions/protocol.ts'

/** a session in which nothing was ever said is only in the way after this */
const EMPTY_MS = 24 * 3_600_000
const MOST = 1000

interface Marks {
  /** what was said before that counts as read */
  since: number
  /** when somebody last looked at a session here */
  seen: Record<string, number>
  pinned: string[]
  /** when a session was put away; 0: it stays in the list even when it is empty */
  hidden: Record<string, number>
  /** the version of its agent that somebody doesn't want to hear about */
  skipped?: Record<string, string>
}

/** What a list knows about a session, to say how it is marked. */
export interface Facts {
  /** when Claude said something last, and when a person did */
  saidAt?: number | null
  wroteAt?: number | null
  /** when anything happened in it last */
  at: number
  /** nothing was ever said in it */
  empty?: boolean
}

const isNumbers = (v: unknown): v is Record<string, number> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((n) => typeof n === 'number')
const isMarks = (v: unknown): v is Marks => {
  const m = v as Partial<Marks> | null
  return typeof m === 'object' && m !== null && typeof m.since === 'number' && isNumbers(m.seen) && isNumbers(m.hidden) && Array.isArray(m.pinned) && m.pinned.every((p) => typeof p === 'string')
}
/** without the oldest ones when there are too many */
const newest = (all: Record<string, number>) => Object.fromEntries(Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, MOST))

/** What is wrong with marks somebody wants to set; null when nothing is. */
export function marksError(body: unknown): string | null {
  const b = body as Partial<Record<keyof MarksBody, unknown>> | null
  if (typeof b !== 'object' || b === null) return 'Nothing to change'
  const set = [b.pinned, b.hidden, b.seen].filter((v) => v !== undefined)
  if (b.skip !== undefined && !(typeof b.skip === 'string' && /^[\w.+-]{1,40}$/.test(b.skip))) return 'skip is a version'
  return (set.length > 0 || b.skip !== undefined) && set.every((v) => typeof v === 'boolean') ? null : 'pinned, hidden and seen are true or false'
}

/** What people did with the sessions in the list, in one file on the host: the same on every device. */
export class MarkStore {
  private readonly file: string
  private readonly now: () => number
  private marks: Marks

  constructor(file: string, now: () => number = Date.now) {
    this.file = file
    this.now = now
    const kept = this.read()
    this.marks = kept ?? { since: now(), seen: {}, pinned: [], hidden: {} }
    if (!kept) this.write()
  }

  of(id: string, { saidAt, wroteAt, at, empty = false }: Facts): Pick<Listed, 'unread' | 'pinned' | 'hidden'> {
    const { since, seen, pinned, hidden } = this.marks
    const away = hidden[id]
    const last = saidAt ?? 0
    return {
      ...(last > Math.max(since, seen[id] ?? 0) && last >= (wroteAt ?? 0) ? { unread: true } : {}),
      ...(pinned.includes(id) ? { pinned: true } : {}),
      // one that goes on after it was put away is back
      ...((away === undefined ? empty && this.now() - at > EMPTY_MS : at <= away) ? { hidden: true } : {}),
    }
  }

  /** Whether somebody said "not now" to this version. */
  skips(id: string, version: string): boolean {
    return this.marks.skipped?.[id] === version
  }

  set(id: string, { pinned, hidden, seen, skip }: MarksBody): void {
    const m = this.marks
    const others = m.pinned.filter((p) => p !== id)
    this.marks = {
      since: m.since,
      seen: seen ? newest({ ...m.seen, [id]: this.now() }) : m.seen,
      pinned: pinned === undefined ? m.pinned : pinned ? [...others, id].slice(-MOST) : others,
      hidden: hidden === undefined ? m.hidden : newest({ ...m.hidden, [id]: hidden ? this.now() : 0 }),
      ...(skip === undefined ? (m.skipped ? { skipped: m.skipped } : {}) : { skipped: Object.fromEntries([...Object.entries(m.skipped ?? {}).filter(([k]) => k !== id), [id, skip]].slice(-MOST)) }),
    }
    this.write()
  }

  private read(): Marks | null {
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch {
      return null
    }
    try {
      const m: unknown = JSON.parse(text)
      if (isMarks(m)) return m
    } catch {
      // the same as one that says something else
    }
    // not worth a console that doesn't start; what is in it stays beside it
    renameSync(this.file, `${this.file}.unreadable`)
    console.warn(`[sessions] ${this.file} can’t be read: pins and hidden sessions start anew`)
    return null
  }

  private write(): void {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const next = `${this.file}.next`
    writeFileSync(next, `${JSON.stringify(this.marks)}\n`, { mode: 0o600 })
    chmodSync(next, 0o600)
    renameSync(next, this.file)
  }
}
