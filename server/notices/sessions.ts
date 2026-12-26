import { open, stat } from 'node:fs/promises'
import type { EventEnvelope, SessionSummary } from '../../src/host-sessions/protocol.ts'
import { aboutSession } from '../../src/notices/protocol.ts'
import type { Terminals } from '../claude/terminals.ts'
import { TranscriptReader } from '../claude/transcript.ts'
import { Line } from '../host-sessions/lines.ts'
import type { Notices } from './notices.ts'
import { askText, nameOf, plain } from './text.ts'
import { Turns, type TurnNews } from './turns.ts'

/** an answer or a click often follows at once: then nobody has to be called */
const ASKS_AFTER_MS = 3000
/** what is older than this when it is first seen isn't news; long enough for a restart in between */
const NEWS_MS = 120_000
/** enough to see where a conversation stands */
const FIRST_LOOK = 1024 * 1024
const MOST_AT_ONCE = 16 * 1024 * 1024

type Tool = { id: string; name: string; input: Record<string, unknown> }

const headline = (title: string, kind: TurnNews['kind']) => `${nameOf(title)} ${kind === 'answer' ? 'answered' : 'stopped with an error'}`

/** Reads what is added to a transcript, from close to its end on. */
class Tail {
  private reader = new TranscriptReader()
  private at: number | null = null

  async read(file: string): Promise<EventEnvelope[]> {
    const { size } = await stat(file)
    if (size === this.at) return []
    // the first look, a file that was written anew, or too much at once
    const fresh = this.at === null || size < this.at || size - this.at > MOST_AT_ONCE
    if (fresh) this.reader = new TranscriptReader()
    const from = fresh ? Math.max(0, size - FIRST_LOOK) : this.at!
    const buf = Buffer.alloc(size - from)
    const f = await open(file, 'r')
    const { bytesRead } = await f.read(buf, 0, buf.length, from).finally(() => f.close())
    const end = buf.lastIndexOf(10, bytesRead - 1) + 1
    // most likely it starts in the middle of a line
    let line = fresh && from > 0 ? buf.indexOf(10) + 1 : 0
    const out: EventEnvelope[] = []
    while (line < end) {
      const nl = buf.indexOf(10, line)
      if (nl > line) out.push(...this.reader.read(buf.toString('utf8', line, nl), from + line))
      line = nl + 1
    }
    this.at = from + end
    return out
  }
}

interface Watched {
  turns: Turns
  line: Line
  tail: Tail
  endedAt: number
  /** the tool it called last, which is the one it asks for */
  tool: Tool | null
  /** since when it waited the last time it was told */
  asked: number
}

/** Tells when Claude has answered, asks or has stopped, in the sessions people run in terminals on this host. `lineOf`: what one of them did and said last. */
export function watchTerminals(terminals: Pick<Terminals, 'states' | 'transcriptFile' | 'subagents'>, notices: Notices, opts: { everyMs?: number; now?: () => number } = {}): { look: () => Promise<void>; stop: () => void; lineOf: (id: string) => Line | null } {
  const now = opts.now ?? Date.now
  const all = new Map<string, Watched>()
  let looking = false

  async function one(s: ReturnType<Terminals['states']>[number]): Promise<void> {
    let w = all.get(s.id)
    if (!w) all.set(s.id, (w = { turns: new Turns(), line: new Line(), tail: new Tail(), endedAt: 0, tool: null, asked: 0 }))
    const about = aboutSession(s.id)
    const path = `/claude?session=${s.id}`
    const tell = (news: TurnNews | null, ts: number) => {
      if (news && now() - ts < NEWS_MS) notices.tell({ kind: news.kind, title: headline(s.title, news.kind), body: plain(news.text), path, about }, ts)
    }
    const file = terminals.transcriptFile(s.id)
    for (const env of file ? await w.tail.read(file) : []) {
      const { event: e, ts } = env
      w.line.next(env)
      if (e.kind === 'tool_use') w.tool = { id: e.toolUseId, name: e.name, input: e.input }
      if (e.kind === 'tool_result' && e.toolUseId === w.tool?.id) w.tool = null
      if (e.kind === 'turn_end') w.endedAt = ts
      const news = w.turns.next(e)
      if (news === 'wrote') notices.forget(about, ts)
      else tell(news, ts)
    }
    // its state is written down a moment after the end of a turn
    if (w.turns.open && (s.state !== 'working' || s.since > w.endedAt)) {
      const running = s.state === 'background' || (s.state !== 'working' && terminals.subagents(s.id, s.startedAt).some((a) => a.state === 'running'))
      tell(w.turns.settled(s.state === 'working' ? 'turn' : running ? 'running' : 'nothing'), w.endedAt)
    }
    // Claude Code doesn't always write down the end of a turn that failed
    if (s.state === 'idle' || s.state === 'background') tell(w.turns.stopped(), s.since)
    if (s.state === 'waiting') {
      if (w.asked !== s.since && now() - s.since >= ASKS_AFTER_MS) {
        w.asked = s.since
        notices.tell({ kind: 'asks', title: `${nameOf(s.title)} needs you`, body: askText(w.tool), path, about }, s.since)
      }
    } else if (w.asked) {
      w.asked = 0
      notices.forget(about)
    }
  }

  async function look(): Promise<void> {
    if (looking) return
    looking = true
    try {
      const states = terminals.states()
      for (const id of all.keys()) if (!states.some((s) => s.id === id)) all.delete(id)
      for (const s of states) await one(s).catch((err: unknown) => console.warn(`[notices] ${s.id}: ${err instanceof Error ? err.message : String(err)}`))
    } finally {
      looking = false
    }
  }

  const timer = setInterval(() => void look().catch((err: unknown) => console.warn(`[notices] ${String(err)}`)), opts.everyMs ?? 2000)
  timer.unref()
  return { look, stop: () => clearInterval(timer), lineOf: (id) => all.get(id)?.line ?? null }
}

/** The same for the sessions that run in SparkMan, which say themselves what happens. */
export function ownSessions(page: '/claude' | '/codex' | '/omp' | '/antigravity', notices: Notices, tasks: (id: string) => number, opts: { asksAfterMs?: number } = {}): (s: SessionSummary, env: EventEnvelope) => void {
  const all = new Map<string, { turns: Turns; pending: Map<string, ReturnType<typeof setTimeout> | null> }>()
  return (s, { event: e }) => {
    let w = all.get(s.id)
    if (!w) all.set(s.id, (w = { turns: new Turns(), pending: new Map() }))
    const about = aboutSession(s.id)
    const path = `${page}?session=${s.id}`
    const tell = (news: TurnNews | null) => news && notices.tell({ kind: news.kind, title: headline(s.title, news.kind), body: plain(news.text), path, about })
    const { pending, turns } = w
    if (e.kind === 'permission_request') {
      const timer = setTimeout(() => {
        pending.set(e.requestId, null)
        notices.tell({ kind: 'asks', title: `${nameOf(s.title)} needs you`, body: askText({ name: e.toolName, input: e.input }), path, about })
      }, opts.asksAfterMs ?? ASKS_AFTER_MS)
      timer.unref()
      pending.set(e.requestId, timer)
      return
    }
    if (e.kind === 'permission_resolved') {
      const timer = pending.get(e.requestId)
      if (timer) clearTimeout(timer)
      if (pending.delete(e.requestId) && timer === null && pending.size === 0) notices.forget(about)
      return
    }
    const news = turns.next(e)
    if (news === 'wrote') notices.forget(about)
    else tell(news)
    if (e.kind !== 'status' || e.state !== 'idle') return
    tell(turns.settled(tasks(s.id) > 0 ? 'running' : 'nothing'))
    tell(turns.stopped())
  }
}
