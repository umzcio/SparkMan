import { open, stat } from 'node:fs/promises'
import type { AgentEvent, BlockedCall } from '../../src/host-sessions/protocol.ts'
import { beside, type Followed } from '../host-sessions/beside.ts'

/** so much of the end of a transcript is read to begin with */
const TAIL = 2 * 1024 * 1024
const LOOK_MS = 1000
const MOST = 4
const MOST_FACTS = 400

/** A transcript of a session: its own, or that of one of its subagents. */
export interface Log {
  file: string
  agent?: string
}

/** Something a transcript says about commands that auto mode refused. */
type Fact = { at: number; what: 'ran'; key: string } | { at: number; what: 'allowed'; commands: string[] } | { at: number; what: 'blocked'; key: string; call: Omit<BlockedCall, 'state' | 'again'> }

interface Line {
  type?: string
  subtype?: string
  timestamp?: string
  isMeta?: boolean
  isSidechain?: boolean
  toolDenialKind?: string
  commands?: unknown
  message?: { content?: unknown }
  /** a message sent while Claude was at work is kept as one of these */
  attachment?: { type?: string; commandMode?: string; prompt?: unknown; origin?: { kind?: string } }
}
type Block = { type?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; content?: unknown; text?: string }

const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? (content as Block[]).map((b) => b.text ?? '').join('\n') : '')

/** What a call does, in the words Claude Code lists it with: the command, or whatever else it was given. */
const commandOf = (input: Record<string, unknown>): string => (typeof input.command === 'string' ? input.command : JSON.stringify(input, null, 2))

/** `[Destructive or Unwanted Actions] …`: the rule it named, or else its first sentence. */
export function reasonIn(text: string): string {
  const reason = /Reason: ([^]*?)(?:\.? If you have other tasks|$)/.exec(text)?.[1].trim() ?? ''
  const [, rule, rest = ''] = /^\[([^\]]+)\]\s*([^]*)$/.exec(reason) ?? [undefined, '', reason]
  return (rule && !/^no rule/i.test(rule) ? rule : rest.split(/(?<=\.)\s/)[0]).slice(0, 200)
}

const timeOf = (raw: string): number => Date.parse(/"timestamp":"([^"]+)"/.exec(raw)?.[1] ?? '') || 0

/** Reads what is new in a transcript whenever it is asked. */
class LogReader {
  private end = -1
  private rest = ''
  private readonly uses = new Map<string, Block>()
  facts: Fact[] = []
  /** when somebody last wrote something; until that is known, when what was read begins */
  since = 0
  private readonly log: Log

  constructor(log: Log) {
    this.log = log
  }

  /** Of the session itself: nobody writes to a subagent. */
  get own(): boolean {
    return !this.log.agent
  }

  /** Whether there was anything new. */
  async read(): Promise<boolean> {
    const { size } = await stat(this.log.file)
    if (size === this.end) return false
    // the first line of what is read may be only the end of one: it isn't JSON then, and is left out
    const from = this.end < 0 || size < this.end ? Math.max(0, size - TAIL) : this.end
    const anew = from !== this.end
    if (anew) this.rest = ''
    const file = await open(this.log.file, 'r')
    try {
      const buf = Buffer.alloc(size - from)
      const { bytesRead } = await file.read(buf, 0, buf.length, from)
      // bytes, so that a character that is only half there yet stays whole
      const lines = (this.rest + buf.toString('latin1', 0, bytesRead)).split('\n')
      this.rest = lines.pop() ?? ''
      this.end = from + bytesRead
      if (anew && from > 0 && this.since === 0) this.since = lines.map(timeOf).find((at) => at > 0) ?? 0
      for (const l of lines) this.line(l)
      this.facts = this.facts.slice(-MOST_FACTS)
    } finally {
      await file.close()
    }
    return true
  }

  private line(raw: string): void {
    if (!/"(?:tool_use|tool_result|permission_retry|queued_command)"|"type":"user"/.test(raw)) return
    let d: Line
    try {
      d = JSON.parse(Buffer.from(raw, 'latin1').toString('utf8')) as Line
    } catch {
      return
    }
    const at = Date.parse(d.timestamp ?? '') || 0
    if (d.subtype === 'permission_retry' && Array.isArray(d.commands)) this.facts.push({ at, what: 'allowed', commands: d.commands.filter((c) => typeof c === 'string') })
    const content = d.message?.content
    const blocks = Array.isArray(content) ? (content as Block[]) : []
    let results = 0
    for (const b of blocks) {
      if (b.type === 'tool_use' && b.id) {
        this.uses.set(b.id, b)
        if (this.uses.size > 200) this.uses.delete(this.uses.keys().next().value!)
      }
      if (b.type !== 'tool_result' || !b.tool_use_id) continue
      results++
      const use = this.uses.get(b.tool_use_id)
      if (!use) continue
      const command = commandOf(use.input ?? {})
      const key = `${use.name} ${command}`
      const { description } = use.input ?? {}
      if (d.toolDenialKind === 'automode-blocked') this.facts.push({ at, what: 'blocked', key, call: { id: b.tool_use_id, tool: use.name ?? 'Tool', command, at, reason: reasonIn(textOf(b.content)), ...(typeof description === 'string' && description ? { description } : {}), ...(this.log.agent ? { agent: this.log.agent } : {}) } })
      else this.facts.push({ at, what: 'ran', key })
    }
    if (results > 0 || d.isMeta || d.isSidechain || this.log.agent) return
    const waited = d.type === 'attachment' && d.attachment?.type === 'queued_command' && d.attachment.commandMode === 'prompt' && (d.attachment.origin?.kind ?? 'human') === 'human'
    const text = d.type === 'user' ? textOf(content) : waited ? textOf(d.attachment?.prompt) : ''
    const word = ALLOWED.exec(text)
    // allows one of them, and says nothing about the others
    if (word) this.facts.push({ at, what: 'allowed', commands: [word[1]] })
    else if (text && !/^\s*<(?:command-|local-command-|bash-|task-notification|system-reminder)/.test(text)) this.since = Math.max(this.since, at)
  }
}

/** The calls that are still blocked: none that ran after all, and none from before somebody's last message. */
export function stillBlocked(facts: Fact[], since: number): BlockedCall[] {
  const calls = new Map<string, BlockedCall>()
  const allowed = new Map<string, number>()
  const sorted = facts.toSorted((a, b) => a.at - b.at)
  for (const f of sorted) {
    if (f.what === 'ran') calls.delete(f.key)
    else if (f.what === 'allowed') {
      for (const c of calls.values())
        if (f.commands.includes(c.command)) {
          c.state = 'allowed'
          allowed.set(`${c.tool} ${c.command}`, f.at)
        }
    } else if (f.what === 'blocked') {
      calls.delete(f.key)
      calls.set(f.key, { ...f.call, state: 'blocked', ...(allowed.has(f.key) ? { again: true } : {}) })
    }
  }
  return [...calls.values()].filter((c) => c.at >= since).slice(-MOST)
}

interface Watch {
  readers: Map<string, LogReader>
  calls: BlockedCall[]
  /** allowed from here, until the transcript says so itself */
  mine: Fact[]
  listeners: Set<(e: AgentEvent) => void>
  timer: ReturnType<typeof setTimeout> | null
}

/** What auto mode refused in the sessions somebody looks at. */
export class BlockedCalls {
  private readonly logs: (id: string) => Log[]
  private readonly lookMs: number
  private readonly watches = new Map<string, Watch>()

  constructor(logs: (id: string) => Log[], lookMs = LOOK_MS) {
    this.logs = logs
    this.lookMs = lookMs
  }

  private watchOf(id: string): Watch {
    let w = this.watches.get(id)
    if (!w) this.watches.set(id, (w = { readers: new Map(), calls: [], mine: [], listeners: new Set(), timer: null }))
    return w
  }

  private async look(id: string, w: Watch): Promise<void> {
    let changed = false
    for (const log of this.logs(id)) {
      let reader = w.readers.get(log.file)
      if (!reader) w.readers.set(log.file, (reader = new LogReader(log)))
      // one can be gone, or not there yet
      changed = (await reader.read().catch(() => false)) || changed
    }
    if (changed) this.tell(w)
  }

  private tell(w: Watch): void {
    const calls = stillBlocked([...[...w.readers.values()].flatMap((r) => r.facts), ...w.mine], Math.max(0, ...[...w.readers.values()].map((r) => (r.own ? r.since : 0))))
    if (JSON.stringify(calls) === JSON.stringify(w.calls)) return
    w.calls = calls
    for (const fn of w.listeners) fn({ kind: 'blocked', calls })
  }

  private follow(id: string, w: Watch): void {
    const next = () => {
      w.timer = null
      if (w.listeners.size === 0) return void this.watches.delete(id)
      w.timer = setTimeout(() => void this.look(id, w).then(next, next), this.lookMs)
      w.timer.unref()
    }
    void this.look(id, w).then(next, next)
  }

  async find(id: string, call: string): Promise<BlockedCall | null> {
    const w = this.watchOf(id)
    await this.look(id, w)
    if (w.listeners.size === 0) this.watches.delete(id)
    return w.calls.find((c) => c.id === call) ?? null
  }

  /** Somebody allowed it from here. */
  allowed(id: string, call: BlockedCall): void {
    const w = this.watches.get(id)
    if (!w) return
    w.mine.push({ at: Date.now(), what: 'allowed', commands: [call.command] })
    this.tell(w)
  }

  along(id: string, source: Followed, after: number): Followed {
    return beside(source, after, {
      now: () => ({ kind: 'blocked', calls: this.watches.get(id)?.calls ?? [] }),
      watch: (fn) => {
        const w = this.watchOf(id)
        w.listeners.add(fn)
        if (w.listeners.size === 1 && !w.timer) this.follow(id, w)
        return () => void w.listeners.delete(fn)
      },
    })
  }
}

/** The command in a message of `allowText`. */
const ALLOWED = /^I allow this exact [^\n]+, once:\n\n```\n([^]*?)\n```\n\n/

/** What a session is told whose own list doesn't have it, or that has no window: a message like any other, so auto mode takes it for what it is. */
export const allowText = ({ tool, command, agent }: Pick<BlockedCall, 'tool' | 'command' | 'agent'>): string =>
  `I allow this exact ${tool === 'Bash' ? 'command' : `use of ${tool}`}, once:\n\n\`\`\`\n${command}\n\`\`\`\n\n${agent ? `Auto mode blocked it in your subagent “${agent}”. Run it yourself now` : 'Run it again now'}, exactly as it is. If auto mode still blocks it, tell me and don't try another way.`
