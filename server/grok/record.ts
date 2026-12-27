import { statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { bytesIn, fieldsOf, messageIn, numberIn, textIn, type Fields } from './protobuf.ts'

/** A call of a tool, by Grok's names in its record. */
export interface RecordCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export type Step = {
  /** when it began and ended, in microseconds: the order of all that is in a record */
  at: number
  end: number | null
} & ({ kind: 'text' | 'thinking'; text: string } | { kind: 'call'; id: string })

/** What somebody wrote, and all that Grok did about it. One that went on by itself has no words of anybody. */
export interface Turn {
  /** the name of the message, which the page's fork points go by */
  id: string
  at: number
  /** those that belong together: what was written while it was at work goes on in the same one */
  request: string
  text: string
  /** Grok began it: something in the background ended, or a plan was approved */
  own: boolean
  /** what had ended in the background, by the call that began it */
  tasks: { call: string; description: string; failed: boolean }[]
  images: number
  steps: Step[]
  /** how it ended, in milliseconds; null for one that goes on, or that another program broke off */
  over: { at: number; cancelled: boolean } | null
}

/** How things are in a conversation. */
export interface Snapshot {
  turns: Turn[]
  /** calls it has made, and that haven't given anything back */
  open: RecordCall[]
  /** what it does with the last message: at work until it says otherwise, also when its program is gone */
  working: boolean
  /** how much is in its context, and how much fits */
  used: number
  size: number
  model: string | null
  effort: string | null
  /** changes when the conversation was summarized */
  summary: string | null
}

interface Message {
  role?: string
  content?: string | { type?: string; text?: string; toolCallId?: string; toolName?: string; args?: Record<string, unknown>; result?: unknown }[]
  providerOptions?: { cursor?: { highLevelToolCallResult?: { isError?: boolean } } }
}

const DONE = 2
const CANCELLED = 4
const BLOB = 'agentKv:blob:'
const microsOf = (f: Fields, micros: number, ms: number): number | null => numberIn(f, micros) ?? ((numberIn(f, ms) ?? 0) * 1000 || null)

/** One that was written while it worked has words of Grok's own around it. */
const saidIn = (text: string) => /^The user sent a message while you were working:\n<user_query>\n([^]*)\n<\/user_query>\n/.exec(text)?.[1] ?? text

/** Grok's own record of a conversation: a database with a tree of blobs in it, each known by its hash. It is only read. */
export class GrokRecord {
  private readonly file: string
  private stamp = ''
  private last: Snapshot | null = null
  private readonly seen = new Set<string>()
  private readonly turns = new Map<string, Turn>()
  private readonly steps = new Map<string, Step | null>()
  private readonly made = new Map<string, RecordCall>()
  private readonly gave = new Map<string, { text: string; failed: boolean }>()
  private searched = false

  constructor(dir: string) {
    this.file = path.join(dir, 'session.sqlite')
  }

  /** When something was last written down; 0 for one without a record. */
  writtenAt(): number {
    return Math.max(...['', '-wal'].map((s) => statSync(this.file + s, { throwIfNoEntry: false })?.mtimeMs ?? 0))
  }

  call(id: string): RecordCall | undefined {
    return this.made.get(id)
  }

  result(id: string): { text: string; failed: boolean } | undefined {
    return this.gave.get(id)
  }

  /** As it is now; null for one that has no message in it. What was read before isn't read again. */
  snapshot(): Snapshot | null {
    const stamp = ['', '-wal'].map((s) => {
      const at = statSync(this.file + s, { throwIfNoEntry: false, bigint: true })
      return at ? `${at.mtimeNs} ${at.size}` : ''
    }).join(' ')
    if (stamp === this.stamp || stamp.trim() === '') return this.last
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(this.file, { readOnly: true })
      this.last = this.read(db)
      this.stamp = stamp
    } catch (err) {
      // it is being written, or a newer Grok writes it differently: what was there before still counts
      if (!/busy|locked/i.test(String(err))) {
        this.stamp = stamp
        console.warn(`[grok] a record can’t be read: ${err instanceof Error ? err.message : String(err)}`)
      }
    } finally {
      db?.close()
    }
    return this.last
  }

  private read(db: DatabaseSync): Snapshot | null {
    const item = db.prepare('select value from ItemTable where key = ?')
    const json = <T>(key: string): T | null => {
      const v = item.get(key)?.value
      return v === undefined || v === null ? null : (JSON.parse(typeof v === 'string' ? v : Buffer.from(v as Uint8Array).toString('utf8')) as T)
    }
    const get = db.prepare('select value from cursorDiskKV where key = ?')
    const blob = (hash: string): Buffer | undefined => {
      const v = get.get(BLOB + hash)?.value
      return v === undefined || v === null ? undefined : Buffer.from(v as Uint8Array)
    }
    const head = json<{ latestRootBlobIdHex?: string }>('agentHost:sessionManifest')?.latestRootBlobIdHex
    const root = fieldsOf(head ? blob(head) : undefined)
    if (root.size === 0) return null
    const messages = bytesIn(root, 1).map((b) => b.toString('hex'))
    let summary: string | null = null
    for (const [n, hash] of messages.entries()) {
      // where one stands doesn't change, unless all that is before it was summarized: then the summary is the first
      if (n === 2 && /"content":(?:\[\{"type":"text","text":)?"\[Previous conversation summary\]/.test(blob(hash)?.subarray(0, 200).toString('utf8') ?? '')) summary = hash
      if (this.seen.has(hash)) continue
      this.seen.add(hash)
      this.heard(blob(hash))
    }
    const open = bytesIn(root, 4).flatMap((b) => this.heard(b))
    const turns = bytesIn(root, 8).map((b) => this.turn(b.toString('hex'), blob))
    const lost = turns.flatMap((t) => t.steps).some((s) => s.kind === 'call' && !this.made.has(s.id))
    if (lost && !this.searched) {
      // those from before a summary aren't among the messages any more, but they are still there
      this.searched = true
      for (const { value } of db.prepare(`select value from cursorDiskKV where key like '${BLOB}%' and substr(value, 1, 8) = cast('{"role":' as blob)`).iterate()) this.heard(Buffer.from(value as Uint8Array))
    }
    const now = messageIn(root, 52)
    const state = numberIn(now, 2)
    const ended = numberIn(now, 4)
    const last = turns.at(-1)
    if (last && !last.over && last.request === textIn(now, 1) && ended && (state === DONE || state === CANCELLED)) last.over = { at: ended, cancelled: state === CANCELLED }
    const context = messageIn(root, 5)
    const turnModel = json<{ modelId?: string; parameters?: { id: string; value: string }[] }>('agentHost:turnModel')
    return {
      turns,
      open: open.filter((c) => !this.gave.has(c.id)),
      working: state !== undefined && state !== DONE && state !== CANCELLED,
      used: numberIn(context, 1) ?? 0,
      size: numberIn(context, 2) ?? 0,
      model: turnModel?.modelId ?? null,
      effort: turnModel?.parameters?.find((p) => p.id === 'reasoning')?.value ?? null,
      summary,
    }
  }

  /** The calls in a message, and what others gave back. */
  private heard(blob: Buffer | undefined): RecordCall[] {
    if (!blob || (blob[0] !== 123 && blob[0] !== 91)) return []
    let m: Message
    try {
      m = JSON.parse(blob.toString('utf8')) as Message
    } catch {
      return []
    }
    if (!Array.isArray(m.content)) return []
    return m.content.flatMap((p) => {
      if (!p.toolCallId) return []
      if (p.type === 'tool-result') {
        const text = typeof p.result === 'string' ? p.result : p.result === undefined ? '' : JSON.stringify(p.result, null, 2)
        this.gave.set(p.toolCallId, { text, failed: m.providerOptions?.cursor?.highLevelToolCallResult?.isError === true })
        return []
      }
      if (p.type !== 'tool-call') return []
      const call = { id: p.toolCallId, name: p.toolName ?? 'tool', args: p.args ?? {} }
      this.made.set(call.id, call)
      return [call]
    })
  }

  private turn(hash: string, blob: (hash: string) => Buffer | undefined): Turn {
    const known = this.turns.get(hash)
    if (known) return known
    const t = messageIn(fieldsOf(blob(hash)), 1)
    const user = fieldsOf(blob(bytesIn(t, 1)[0]?.toString('hex') ?? ''))
    const id = textIn(t, 10) || textIn(user, 2)
    const over = messageIn(t, 17)
    const state = numberIn(over, 2)
    const end = numberIn(over, 4)
    const turn: Turn = {
      id: id || hash,
      at: microsOf(user, 1003, 25) ?? 0,
      request: textIn(t, 3),
      text: saidIn(textIn(user, 1)),
      own: numberIn(user, 5) === 1,
      tasks: bytesIn(user, 1002).map((b) => {
        const task = fieldsOf(b)
        return { call: textIn(task, 10), description: textIn(task, 4), failed: (numberIn(task, 1001) ?? 0) !== 0 }
      }),
      images: bytesIn(messageIn(user, 3), 1).length,
      steps: bytesIn(t, 2).flatMap((b) => this.step(b.toString('hex'), blob) ?? []),
      over: end && (state === DONE || state === CANCELLED) ? { at: end, cancelled: state === CANCELLED } : null,
    }
    this.turns.set(hash, turn)
    return turn
  }

  private step(hash: string, blob: (hash: string) => Buffer | undefined): Step | null {
    const known = this.steps.get(hash)
    if (known !== undefined) return known
    const s = fieldsOf(blob(hash))
    const [text, call, thinking] = [1, 2, 3].map((n) => messageIn(s, n))
    let step: Step | null = null
    if (text.size > 0) step = { kind: 'text', text: textIn(text, 1), at: microsOf(text, 1000, 2) ?? 0, end: microsOf(text, 1001, 3) }
    else if (thinking.size > 0) step = { kind: 'thinking', text: textIn(thinking, 1), at: microsOf(thinking, 1000, 3) ?? 0, end: microsOf(thinking, 1001, 4) }
    else if (textIn(call, 57)) step = { kind: 'call', id: textIn(call, 57), at: microsOf(call, 1005, 59) ?? 0, end: microsOf(call, 1006, 60) }
    this.steps.set(hash, step)
    return step
  }
}

export type Item =
  | { kind: 'user'; at: number; turn: Turn }
  | { kind: 'text' | 'thinking'; at: number; id: string; text: string }
  | { kind: 'call'; at: number; call: RecordCall }
  | { kind: 'result'; at: number; call: RecordCall; result: { text: string; failed: boolean } }
  /** `last` is the name of the message the turn ended with */
  | { kind: 'end'; at: number; last: string; cancelled: boolean; tookMs: number }
  | { kind: 'summarized'; at: number }
  /** somebody took messages back in the window */
  | { kind: 'rewound'; at: number; turns: number }

/** What happens in a conversation from some point on, by its record. */
export class Follower {
  readonly record: GrokRecord
  /** the time up to which everything is known, in microseconds */
  place: number
  snapshot: Snapshot | null = null
  private looked = false
  private summary: string | null = null
  private turns: string[] = []
  /** the messages, steps and ends that are known */
  private readonly known = new Set<string>()

  constructor(record: GrokRecord, after = 0) {
    this.record = record
    this.place = after
  }

  next(): Item[] {
    const now = this.record.snapshot()
    if (now === this.snapshot && this.looked) return []
    const first = !this.looked
    const from = this.place
    this.looked = true
    this.snapshot = now
    if (!now) return []
    const items: Item[] = []
    const add = (item: Item) => {
      items.push(item)
      this.place = Math.max(this.place, item.at)
    }
    /** whether it is new; what there was before the first look is told by its time */
    const isNew = (key: string, at: number) => {
      if (this.known.has(key)) return false
      this.known.add(key)
      return !first || at > from
    }
    const ids = now.turns.map((t) => t.id)
    const gone = this.turns.filter((id) => !ids.includes(id)).length
    if (gone > 0) add({ kind: 'rewound', at: this.place, turns: gone })
    this.turns = ids
    if (!first && now.summary !== null && now.summary !== this.summary) add({ kind: 'summarized', at: this.place })
    this.summary = now.summary
    for (const [n, turn] of now.turns.entries()) {
      if (isNew(turn.id, turn.at)) add({ kind: 'user', at: turn.at, turn })
      for (const [i, s] of turn.steps.entries()) {
        const id = `${turn.id}/${i}`
        if (s.kind !== 'call') {
          if (isNew(id, s.at)) add({ kind: s.kind, at: s.at, id, text: s.text })
          continue
        }
        // it is a step once it is done; before that it was among the open ones
        const call = this.record.call(s.id) ?? { id: s.id, name: 'tool', args: {} }
        if (isNew(s.id, s.at)) add({ kind: 'call', at: s.at, call })
        if (isNew(id, s.end ?? s.at)) add({ kind: 'result', at: s.end ?? s.at, call, result: this.record.result(s.id) ?? { text: '', failed: false } })
      }
      // one that was written while it worked goes on in the next
      if (!turn.over || now.turns[n + 1]?.request === turn.request || !isNew(`${turn.id}/end`, turn.over.at * 1000)) continue
      const began = now.turns.find((t) => t.request === turn.request)!
      add({ kind: 'end', at: Math.max(turn.over.at * 1000, this.place), last: turn.id, cancelled: turn.over.cancelled, tookMs: Math.max(0, turn.over.at - Math.round(began.at / 1000)) })
    }
    for (const call of now.open) {
      if (this.known.has(call.id)) continue
      this.known.add(call.id)
      // the time it was made isn't known before it is done
      add({ kind: 'call', at: this.place, call })
    }
    return items
  }
}
