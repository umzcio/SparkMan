import { open, stat, type FileHandle } from 'node:fs/promises'
import { isClaudeMode, modelLabel, type AgentEvent, type EventEnvelope } from '../../src/host-sessions/protocol.ts'
import { splitFiles } from '../host-sessions/files.ts'
import { clip, resultText } from './normalize.ts'
import { pictureName, picturesIn } from './pictures.ts'

/** One line of a Claude Code transcript (`~/.claude/projects/<folder>/<session>.jsonl`), as far as it is read here. */
interface Line {
  type?: string
  subtype?: string
  uuid?: string
  parentUuid?: string | null
  timestamp?: string
  isMeta?: boolean
  isSidechain?: boolean
  isCompactSummary?: boolean
  isApiErrorMessage?: boolean
  origin?: { kind?: string }
  message?: { id?: string; model?: string; content?: unknown; usage?: Usage }
  effort?: string
  attachment?: { type?: string; prompt?: unknown; commandMode?: string; origin?: { kind?: string } }
  content?: unknown
  /** of a message that waits for Claude: `enqueue`, and `remove`, `dequeue` or `popAll` once it doesn't */
  operation?: string
  level?: string
  durationMs?: number
  permissionMode?: string
  /** the program that wrote the line: `cli` in a terminal */
  entrypoint?: string
}

interface Usage {
  input_tokens?: number
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
  output_tokens?: number
}

/** What a request and its answer take up together: the number Claude Code itself goes by. */
const taken = (u: Usage): number => (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0)

type Block = { type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean; content?: unknown }

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const tag = (s: string, name: string): string | undefined => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s)?.[1].trim()
const info = (source: string, text: string): AgentEvent => ({ kind: 'notice', level: 'info', source, text })

const fromSession = (s: string): AgentEvent => info('message', `A message from ${/from-name="([^"]{1,60})"/.exec(s)?.[1] ?? 'another session'} arrived`)

/** A model by its name in Claude Code's list, or an effort: what somebody picked. */
export interface Pick {
  model?: string
  effort?: string
}

/** ``Set model to `Opus 5.6 (default)` for this session only with `high` effort``, and what `/effort` says. */
function pickIn(d: Line): Pick | null {
  const raw = typeof d.message?.content === 'string' ? d.message.content : typeof d.content === 'string' ? d.content : ''
  const out = tag(raw.replace(ANSI, ''), 'local-command-stdout')?.replaceAll('`', '')
  if (!out) return null
  const effort = /^Set effort level to (\w+)/.exec(out)?.[1]
  if (effort) return { effort: effort.toLowerCase() }
  const model = /^Set model to (.+?)(?: \(default\))?(?: for this session only| and saved| with \w+ effort| ·|$)/.exec(out)?.[1]
  const its = / (\w+) effort\b/.exec(out)?.[1]
  return model ? { model, ...(its ? { effort: its.toLowerCase() } : {}) } : null
}

/** What a user line says: the person's own words, a command and its output, or a note from Claude Code itself. */
function userText(raw: string, uuid: string | undefined, images = 0, pictures: string[] = []): AgentEvent[] {
  const s = raw.replace(ANSI, '').trim()
  const command = tag(s, 'command-name')
  // opened from the page, too: what came of it follows
  if (command === '/model' || command === '/effort') return []
  if (command) return [{ kind: 'user', text: [command, tag(s, 'command-args')].filter(Boolean).join(' ') }]
  const out = tag(s, 'local-command-stdout') ?? tag(s, 'local-command-stderr')
  if (out !== undefined && /^(?:Set model to|Set effort level to|Kept model as) /.test(out)) return /^Kept/.test(out) ? [] : [info('model', out.replaceAll('`', '').replace(/: .*$/s, ''))]
  if (out !== undefined) return out ? [{ kind: 'command_output', text: clip(out) }] : []
  if (s.startsWith('<task-notification>')) return [info('task', tag(s, 'summary') ?? 'A background task ended')]
  if (s.startsWith('[Request interrupted by user')) return [info('interrupted', 'Interrupted')]
  const plain = s.replace(/<\/?pasted_content\b[^>]*>\n?/g, '')
  // a terminal names the pictures in the text, which come with it
  const { text, files } = splitFiles((images ? plain.replace(/\[Image #\d+\] ?/g, '') : plain).trim())
  if (!text && !images && files.length === 0) return []
  return [{ kind: 'user', text, ...(uuid ? { uuid } : {}), ...(images ? { images } : {}), ...(pictures.length ? { pictures } : {}), ...(files.length ? { files } : {}) }]
}

/** `at`: where the line starts, which the pictures in it are named by. */
function userLine(d: Line, at: number): AgentEvent[] {
  if (d.isCompactSummary) return []
  const content = d.message?.content
  if (typeof content === 'string') {
    if (d.origin?.kind === 'peer') return [fromSession(content)]
    return d.isMeta ? [] : userText(content, d.uuid)
  }
  if (!Array.isArray(content)) return []
  const blocks = content as Block[]
  const pictures = picturesIn(content).map((p, n) => ({ tool: p.tool, name: pictureName(at, n, p.type) }))
  const results = blocks.flatMap((b): AgentEvent[] => {
    if (b.type !== 'tool_result' || !b.tool_use_id) return []
    const its = pictures.filter((p) => p.tool === b.tool_use_id).map((p) => p.name)
    return [{ kind: 'tool_result', toolUseId: b.tool_use_id, content: clip(resultText(b.content)), isError: b.is_error === true, ...(its.length ? { pictures: its } : {}) }]
  })
  if (results.length > 0 || d.isMeta) return results
  return userText(blocks.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).filter(Boolean).join('\n'), d.uuid, blocks.filter((b) => b.type === 'image').length, pictures.map((p) => p.name))
}

function assistantLine(d: Line): AgentEvent[] {
  const { id = d.uuid ?? '', content, model } = d.message ?? {}
  if (!Array.isArray(content)) return []
  return (content as Block[]).flatMap((b): AgentEvent[] => {
    if (b.type === 'thinking' && b.thinking) return [{ kind: 'thinking', messageId: id, text: b.thinking }]
    if (b.type === 'tool_use' && b.id) return [{ kind: 'tool_use', toolUseId: b.id, name: b.name ?? 'Tool', input: b.input ?? {} }]
    if (b.type !== 'text' || !b.text) return []
    if (d.isApiErrorMessage) return [{ kind: 'notice', level: 'warning', source: 'api', text: b.text }]
    // Claude Code's own filler for a turn that had nothing to answer
    return model === '<synthetic>' ? [] : [{ kind: 'assistant_text', messageId: id, text: b.text }]
  })
}

function systemLine(d: Line): AgentEvent[] {
  const text = typeof d.content === 'string' ? d.content : ''
  switch (d.subtype) {
    case 'turn_duration':
      return [{ kind: 'turn_end', costUsd: 0, durationMs: d.durationMs ?? 0, isError: false, numTurns: 1 }]
    case 'compact_boundary':
      return [info('compact', 'Context compacted: earlier conversation was summarized to free up room.')]
    case 'informational':
      return text ? [{ kind: 'notice', level: d.level === 'warning' ? 'warning' : 'info', source: 'info', text }] : []
    case 'scheduled_task_fire':
      return text ? [info('schedule', text)] : []
    case 'local_command':
      return text ? userText(text, undefined) : []
    default:
      return []
  }
}

/** Without the tags Claude Code puts around what was written, such as `<bash-input>`. */
const bare = (s: string): string => s.replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?>/g, '\n').trim()

/** As it was written: only without what Claude Code itself puts around it, not without tags that belong to it. */
const written = (s: string): string => s.replace(/<\/?(?:pasted_content|bash-input)(?:\s[^<>]*)?>\n?/g, '').trim()

/** What somebody wrote while Claude was working; null for what programs and other sessions queue: `<task-notification>` … */
function queuedText(content: unknown): string | null {
  const raw = typeof content === 'string' ? content.trim() : ''
  if (!raw || /^<[a-z]+(?:-[a-z]+)+[\s>]/.test(raw)) return null
  const said = userText(raw.replace(/\[Image #\d+\] ?/g, ''), undefined)[0]
  return said?.kind === 'user' && said.text ? said.text : 'Attached files'
}

/** The kinds of line that can show up in a chat; the rest (most of the file) isn't worth parsing. */
const WANTED = /"type":"(?:user|assistant|system|attachment|permission-mode|queue-operation)"/

export interface Said {
  ts: number
  seq: number
}

/** Turns the lines of one transcript into the events the chat is drawn from. */
export class TranscriptReader {
  private readonly agent: boolean
  /** which of the person's messages each entry came after, to notice when the conversation went back */
  private readonly turnOf = new Map<string, number>()
  private turn = 0
  private lastAssistant = ''
  /** the one that answered last */
  model = ''
  private mode = ''
  private told = false
  private context = { tokens: 0, effort: '' }
  /** counts until an answer shows it; `turn`: the one it was picked in, when Claude may have been working */
  private pick: (Pick & { turn?: number; passed?: string }) | null = null
  /** messages Claude hasn't got to */
  private queued: Array<{ raw: string; text: string; whole: string }> = []
  /** how often what waited went back into the message box */
  takenBack = 0
  /** the last thing said in a terminal, not in a session run by a program: when, and which number it has */
  terminal: Said = { ts: 0, seq: 0 }

  constructor(opts: { agent?: boolean } = {}) {
    this.agent = opts.agent === true
  }

  /** Somebody picked something in the window, which Claude Code doesn't write down while Claude works. */
  picked(pick: Pick): void {
    this.pick = { ...this.pick, ...pick, turn: this.turn, passed: undefined }
  }

  /** What was picked and hasn't shown in an answer yet. */
  get waiting(): AgentEvent | null {
    return this.pick && { kind: 'picked', ...(this.pick.model ? { model: this.pick.model } : {}), ...(this.pick.effort ? { effort: this.pick.effort } : {}) }
  }

  /** An answer says what it was made with: then that counts again. */
  private answered(id: string, model: string, effort: string): AgentEvent[] {
    const p = this.pick
    if (!p) return []
    const itsModel = !p.model || p.model.replace(/ \(.*$/, '') === modelLabel(model)
    if (p.turn !== undefined && !itsModel && (p.passed ?? id) === id) {
      // it was on its way already
      p.passed = id
      return []
    }
    // unlike a model, an effort only counts from the next message on
    if (p.turn === this.turn && itsModel && p.effort && p.effort !== effort) return []
    this.pick = null
    return [{ kind: 'picked' }]
  }

  private queue(d: Line): AgentEvent[] {
    if (d.operation === 'popAll') {
      this.takenBack += 1
      this.queued = []
      return [{ kind: 'queued', on: false }]
    }
    const text = queuedText(d.content)
    if (text === null) return []
    const raw = bare(d.content as string)
    if (d.operation !== 'enqueue') return this.unqueue((q) => q === raw, 1)
    this.queued.push({ raw, text, whole: written(d.content as string) })
    return [{ kind: 'queued', on: true, text }]
  }

  /** What waits right now, with the files that come with it named in its text. */
  get waitingTexts(): string[] {
    return this.queued.map((q) => q.whole)
  }

  private unqueue(is: (raw: string) => boolean, most = Infinity): AgentEvent[] {
    const out: AgentEvent[] = []
    this.queued = this.queued.filter((q) => {
      if (out.length >= most || !is(q.raw)) return true
      out.push({ kind: 'queued', on: false, text: q.text })
      return false
    })
    return out
  }

  /** One that waited until Claude was done isn't named when its turn comes: its text is there, as a message of its own or in one. */
  private arrived(d: Line, events: AgentEvent[]): AgentEvent[] {
    if (this.queued.length === 0 || d.type !== 'user') return events
    const c = d.message?.content
    const raw = typeof c === 'string' ? c : Array.isArray(c) ? (c as Block[]).map((x) => (x.type === 'text' ? (x.text ?? '') : '')).join('\n') : ''
    const lines = ['', bare(raw), ...events.map((e) => (e.kind === 'user' ? e.text : '')), ''].join('\n')
    return [...this.unqueue((q) => lines.includes(`\n${q}\n`)), ...events]
  }

  /** `at` is where the line starts in the file: with it, a number means the same event however often the file is read. */
  read(line: string, at: number): EventEnvelope[] {
    if (!WANTED.test(line)) return []
    let d: Line
    try {
      d = JSON.parse(line) as Line
    } catch {
      return []
    }
    if (!this.agent && d.isSidechain) return []
    const events = [...this.changedMode(d), ...this.arrived(d, this.events(d, at))]
    if (d.uuid) this.turnOf.set(d.uuid, this.turn)
    const ts = Date.parse(d.timestamp ?? '') || 0
    if (d.entrypoint === 'cli' && (d.type === 'user' || d.type === 'assistant') && events.some((e) => e.kind !== 'context' && e.kind !== 'mode' && e.kind !== 'picked')) this.terminal = { ts, seq: at + events.length }
    return events.map((event, i) => ({ seq: at + 1 + i, ts, event }))
  }

  /** A message says which mode it was sent in; the lines that are only about the mode come later. */
  private changedMode(d: Line): AgentEvent[] {
    if (this.agent || !isClaudeMode(d.permissionMode) || d.permissionMode === this.mode) return []
    // once messages say it, those lines would only bring back an older one
    if (d.type === 'user') this.told = true
    else if (this.told) return []
    this.mode = d.permissionMode
    return [{ kind: 'mode', mode: d.permissionMode }]
  }

  private saidPicked(d: Line): AgentEvent[] {
    const pick = this.agent ? null : pickIn(d)
    if (!pick) return []
    // the next answer is one that began after it
    this.pick = { ...(pick.model ? {} : this.pick), ...pick, turn: undefined, passed: undefined }
    return this.waiting ? [this.waiting] : []
  }

  private events(d: Line, at: number): AgentEvent[] {
    switch (d.type) {
      case 'attachment': {
        const a = d.attachment
        if (a?.type !== 'queued_command' || typeof a.prompt !== 'string') return []
        if (a.commandMode === 'task-notification' || a.origin?.kind === 'task-notification') return userText(a.prompt, undefined)
        return a.origin?.kind === 'peer' ? [fromSession(a.prompt)] : userText(a.prompt, undefined)
      }
      case 'queue-operation':
        return this.queue(d)
      case 'user': {
        const out = [...userLine(d, at), ...this.saidPicked(d)]
        if (!out.some((e) => e.kind === 'user')) {
          // a finished tool call belongs to the turn: a fork before it would lose it
          if (d.uuid && out.some((e) => e.kind === 'tool_result')) this.lastAssistant = d.uuid
          return out
        }
        const from = d.parentUuid ? this.turnOf.get(d.parentUuid) : undefined
        const back = !this.agent && from !== undefined && from < this.turn
        this.turn += 1
        return back ? [info('rewind', 'Went back to an earlier message here'), ...out] : out
      }
      case 'assistant': {
        if (d.uuid) this.lastAssistant = d.uuid
        const { model, usage } = d.message ?? {}
        const out = assistantLine(d)
        if (!model || model === '<synthetic>') return out
        const [tokens, effort] = [usage ? taken(usage) : 0, d.effort ?? this.context.effort]
        // every part of an answer repeats it
        if (tokens > 0 && (tokens !== this.context.tokens || effort !== this.context.effort)) {
          this.context = { tokens, effort }
          out.unshift({ kind: 'context', tokens, ...(effort ? { effort } : {}) })
        }
        if (model !== this.model) out.unshift({ kind: 'model', model })
        this.model = model
        return [...out, ...this.answered(d.message?.id ?? '', model, effort)]
      }
      case 'system': {
        const out = [...systemLine(d), ...(d.subtype === 'local_command' ? this.saidPicked(d) : [])]
        if (d.subtype === 'compact_boundary') {
          this.context.tokens = 0
          out.push({ kind: 'context', tokens: null })
        }
        if (d.subtype !== 'turn_duration' || !this.lastAssistant) return out
        return [{ kind: 'checkpoint', assistantUuid: this.lastAssistant }, ...out]
      }
      default:
        return []
    }
  }
}

const FIRST_READ = 3 * 1024 * 1024
const MOST = 32 * 1024 * 1024
/** how far back it looks for the last thing the reader wrote themselves: Claude can work for a long time on one message */
const FARTHEST = 96 * 1024 * 1024
/** enough to see what is going on, without reading a transcript of hundreds of MB */
const ENOUGH = 60

async function readRange(file: FileHandle, from: number, to: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(Math.max(0, to - from))
  let got = 0
  while (got < buf.length) {
    const { bytesRead } = await file.read(buf, got, buf.length - got, from + got)
    if (bytesRead === 0) break
    got += bytesRead
  }
  return buf.subarray(0, got)
}

const nextTurn = () => new Promise<void>((r) => setImmediate(r))

/** Reads whole lines out of `buf`, which starts at `from` in the file; says where the first unfinished line starts. */
async function readLines(reader: TranscriptReader, buf: Buffer, from: number, out: EventEnvelope[]): Promise<number> {
  let at = 0
  let since = 0
  for (let nl = buf.indexOf(10, at); nl >= 0; nl = buf.indexOf(10, at)) {
    if (nl > at) for (const e of reader.read(buf.toString('utf8', at, nl), from + at)) out.push(e)
    since += nl - at
    at = nl + 1
    // the page and everybody else's requests go on in between
    if (since > 1024 * 1024) {
      since = 0
      await nextTurn()
    }
  }
  return from + at
}

const isMessage = (e: EventEnvelope) => e.event.kind === 'user' || e.event.kind === 'assistant_text'

/** A transcript on disk, followed while somebody looks at it. */
export class TranscriptFeed {
  /** where it is; a session where nothing was said yet has none */
  private readonly file: () => string | null
  private readonly opts: { agent?: boolean; pollMs?: number }
  private reader: TranscriptReader
  private events: EventEnvelope[] = []
  /** everything before this has been read */
  private end = 0
  private readonly listeners = new Set<(env: EventEnvelope) => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private loading: Promise<void> | null = null

  constructor(file: string | (() => string | null), opts: { agent?: boolean; pollMs?: number } = {}) {
    this.file = typeof file === 'string' ? () => file : file
    this.opts = opts
    this.reader = new TranscriptReader(opts)
  }

  get watched(): boolean {
    return this.listeners.size > 0
  }

  /** What the file says up to now. */
  async all(): Promise<EventEnvelope[]> {
    await this.refresh()
    return [...this.events, ...this.waiting()]
  }

  private waiting(): EventEnvelope[] {
    const event = this.reader.waiting
    return event ? [{ seq: this.events.at(-1)?.seq ?? 0, ts: Date.now(), event }] : []
  }

  /** Somebody picked another model or effort for the session from here. */
  picked(pick: Pick): void {
    this.reader.picked(pick)
    for (const env of this.waiting()) for (const fn of this.listeners) fn(env)
  }

  /** Messages that wait until Claude gets to them, and how often such messages were taken back, as far as the file has been read. */
  get queue(): { waiting: string[]; takenBack: number } {
    return { waiting: this.reader.waitingTexts, takenBack: this.reader.takenBack }
  }

  /** The last thing said in a terminal, as far as the file has been read. */
  get terminal(): Said {
    return this.reader.terminal
  }

  /** The model that answered last, as far as the file has been read. */
  get model(): string | null {
    return this.reader.model || null
  }

  eventsAfter(after: number): EventEnvelope[] {
    return [...this.events.filter((e) => e.seq > after), ...this.waiting()]
  }

  subscribe(fn: (env: EventEnvelope) => void): () => void {
    this.listeners.add(fn)
    this.follow()
    return () => {
      this.listeners.delete(fn)
      if (this.listeners.size > 0 || !this.timer) return
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private follow(): void {
    if (this.timer || this.listeners.size === 0) return
    this.timer = setTimeout(() => {
      void this.refresh()
        .catch(() => undefined)
        .then(() => {
          this.timer = null
          this.follow()
        })
    }, this.opts.pollMs ?? 200)
    this.timer.unref?.()
  }

  private refresh(): Promise<void> {
    this.loading ??= this.load().finally(() => {
      this.loading = null
    })
    return this.loading
  }

  private async load(): Promise<void> {
    const name = this.file()
    if (name === null) return
    const { size } = await stat(name)
    if (size === this.end) return
    const file = await open(name, 'r')
    try {
      // the first look, or a file that was written anew
      if (this.end === 0 || size < this.end) {
        const first = this.end === 0
        await this.readEnd(file, size)
        // somebody was already waiting for the first message
        if (first) for (const env of this.events) for (const fn of this.listeners) fn(env)
      } else {
        const fresh: EventEnvelope[] = []
        this.end = await readLines(this.reader, await readRange(file, this.end, size), this.end, fresh)
        for (const env of fresh) {
          this.events.push(env)
          for (const fn of this.listeners) fn(env)
        }
      }
    } finally {
      await file.close()
    }
  }

  private async readEnd(file: FileHandle, size: number): Promise<void> {
    for (let want = FIRST_READ; ; ) {
      const start = Math.max(0, size - want)
      let buf = await readRange(file, start, size)
      let from = start
      if (start > 0) {
        // most likely in the middle of a line
        const nl = buf.indexOf(10)
        buf = nl < 0 ? buf.subarray(buf.length) : buf.subarray(nl + 1)
        from = nl < 0 ? size : start + nl + 1
      }
      const reader = new TranscriptReader(this.opts)
      const events: EventEnvelope[] = []
      const end = await readLines(reader, buf, from, events)
      const enough = want >= MOST || events.filter(isMessage).length >= ENOUGH
      const asked = want >= FARTHEST || this.opts.agent || events.some((e) => e.event.kind === 'user')
      if (start > 0 && !(enough && asked)) {
        want = Math.min(want * 3, asked ? MOST : FARTHEST)
        continue
      }
      if (start > 0) events.unshift({ seq: start, ts: events[0]?.ts ?? 0, event: info('earlier', 'This is the latest part. The conversation goes back further than is shown here.') })
      this.reader = reader
      this.events = events
      this.end = end
      return
    }
  }
}
