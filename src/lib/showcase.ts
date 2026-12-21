/**
 * Showcase: many prompts streamed into one model at once, watched live. Each prompt is its own streamed chat
 * request; the page follows a run over SSE (appended text and current figures every FRAME_MS).
 */
import type { ShowcaseDelta, ShowcaseInput, ShowcaseSession, ShowcaseStream } from '@/api/types'

/** An OpenAI-compatible endpoint: base ending in /v1, model name, optional key. */
export interface ChatTarget {
  baseUrl: string
  model: string
  apiKey?: string
}

/** What a streamed chat call reports at its end (server/bench/client.ts's streamChat fits). */
export interface ChatResult {
  ok: boolean
  status: number
  error: string | null
  firstTokenAt: number | null
  lastTokenAt: number | null
  completionTokens: number
}

export type ChatFn = (
  target: ChatTarget,
  body: Record<string, unknown>,
  signal: AbortSignal,
  now: () => number,
  onDelta: (d: { content: string; reasoning: string; at: number }) => void,
) => Promise<ChatResult>

/** The thinking switches the common servers read. */
const thinkingFlags = (on: boolean) => ({ chat_template_kwargs: { enable_thinking: on, thinking: on, thinking_mode: on ? 'enabled' : 'disabled' } })

export const SHOWCASE_LIMITS = { prompts: 32, promptChars: 4000, minTokens: 16, maxTokens: 4096, maxTemperature: 2 }
/** finished runs kept (with their text) for the page's history */
const KEEP = 10
/** a run nobody has watched for this long is cancelled */
export const ORPHAN_MS = 20_000
const RATE_MS = 500
const FRAME_MS = 200
const PING_MS = 15_000
/** per stream; far above what maxTokens can produce, it only guards memory */
const TEXT_CAP = 200_000
/** a stream gives up after this long */
const STREAM_TIMEOUT_MS = 15 * 60_000

export interface ShowcaseTarget extends ChatTarget {
  label: string
  nodeIds: string[]
}

export type ShowcaseEvent = { type: 'state'; session: ShowcaseSession } | { type: 'delta'; delta: ShowcaseDelta } | { type: 'end'; session: ShowcaseSession } | { type: 'ping' }

interface Run {
  session: ShowcaseSession
  abort: AbortController
  viewers: number
  /** last time someone was watching */
  seenAt: number
  /** bumped on every change, so followers know when to send a frame */
  rev: number
}

const round1 = (n: number) => Math.round(n * 10) / 10

/** Checked input, or the reason it isn't valid. */
export function checkShowcaseInput(v: Partial<ShowcaseInput>): ShowcaseInput | string {
  const L = SHOWCASE_LIMITS
  if (typeof v.deploymentId !== 'string' || !v.deploymentId) return 'deploymentId is required'
  if (v.route !== 'engine' && v.route !== 'gateway') return 'route must be engine or gateway'
  if (!Array.isArray(v.prompts) || v.prompts.length < 1 || v.prompts.length > L.prompts) return `prompts must be 1 to ${L.prompts} strings`
  const prompts = v.prompts.map((p) => (typeof p === 'string' ? p.trim() : ''))
  if (prompts.some((p) => !p || p.length > L.promptChars)) return `each prompt must be 1 to ${L.promptChars} characters`
  if (!Number.isInteger(v.maxTokens) || v.maxTokens! < L.minTokens || v.maxTokens! > L.maxTokens) return `maxTokens must be a whole number from ${L.minTokens} to ${L.maxTokens}`
  if (typeof v.temperature !== 'number' || !Number.isFinite(v.temperature) || v.temperature < 0 || v.temperature > L.maxTemperature) return `temperature must be 0 to ${L.maxTemperature}`
  return { deploymentId: v.deploymentId, route: v.route, prompts, maxTokens: v.maxTokens!, temperature: Math.round(v.temperature * 100) / 100, thinking: v.thinking === true, fill: v.fill === true }
}

export class ShowcaseManager {
  private runs = new Map<string, Run>()
  private watchdog: NodeJS.Timeout
  private resolve: (deploymentId: string, route: ShowcaseInput['route']) => ShowcaseTarget
  private now: () => number
  private chat: ChatFn

  constructor(resolve: (deploymentId: string, route: ShowcaseInput['route']) => ShowcaseTarget, chat: ChatFn, now: () => number = Date.now) {
    this.resolve = resolve
    this.now = now
    this.chat = chat
    this.watchdog = setInterval(() => this.cancelOrphans(), 1000)
    this.watchdog.unref?.()
  }

  /** Newest first: the running ones, then the kept finished ones. */
  list(): ShowcaseSession[] {
    return [...this.runs.values()].map((r) => r.session).sort((a, b) => b.startedAt - a.startedAt)
  }

  get(id: string): ShowcaseSession | null {
    return this.runs.get(id)?.session ?? null
  }

  start(raw: Partial<ShowcaseInput>): ShowcaseSession {
    const input = checkShowcaseInput(raw)
    if (typeof input === 'string') throw new Error(input)
    const busy = [...this.runs.values()].find((r) => r.session.status === 'running' && r.session.deploymentId === input.deploymentId)
    if (busy) throw new Error(`A showcase is already running on ${busy.session.label}`)
    const target = this.resolve(input.deploymentId, input.route)
    const now = this.now()
    const session: ShowcaseSession = {
      id: `sc-${now.toString(36)}-${crypto.randomUUID().slice(0, 6)}`,
      deploymentId: input.deploymentId,
      model: target.model,
      label: target.label,
      route: input.route,
      nodeIds: target.nodeIds,
      maxTokens: input.maxTokens,
      temperature: input.temperature,
      thinking: input.thinking,
      fill: input.fill,
      status: 'running',
      startedAt: now,
      endedAt: null,
      streams: input.prompts.map((prompt) => ({ prompt, status: 'pending', content: '', reasoning: '', tokens: 0, ttftMs: null, tokPerSec: 0, error: null })),
      totalTokens: 0,
      tokPerSec: 0,
      peakTokPerSec: 0,
      rate: [],
      error: null,
    }
    const run: Run = { session, abort: new AbortController(), viewers: 0, seenAt: now, rev: 0 }
    this.runs.set(session.id, run)
    void this.execute(run, target)
    return structuredClone(session)
  }

  cancel(id: string): ShowcaseSession {
    const run = this.runs.get(id)
    if (!run) throw new Error('Showcase not found')
    if (run.session.status === 'running') run.abort.abort()
    return structuredClone(run.session)
  }

  stop(): void {
    clearInterval(this.watchdog)
    for (const r of this.runs.values()) r.abort.abort()
  }

  private cancelOrphans(): void {
    const now = this.now()
    for (const r of this.runs.values()) {
      if (r.session.status === 'running' && r.viewers === 0 && now - r.seenAt > ORPHAN_MS) {
        r.session.error = 'Nobody was watching, so it was stopped'
        r.abort.abort()
      }
    }
  }

  private async execute(run: Run, target: ShowcaseTarget): Promise<void> {
    const s = run.session
    const signal = run.abort.signal
    let lastTotal = 0
    let lastAt = s.startedAt
    const sample = () => {
      const t = this.now()
      const total = s.streams.reduce((n, x) => n + x.tokens, 0)
      s.totalTokens = total
      s.tokPerSec = t > lastAt ? round1(((total - lastTotal) / (t - lastAt)) * 1000) : 0
      s.peakTokPerSec = Math.max(s.peakTokPerSec, s.tokPerSec)
      s.rate.push(s.tokPerSec)
      lastTotal = total
      lastAt = t
      run.rev++
    }
    const ticker = setInterval(sample, RATE_MS)
    await Promise.all(s.streams.map((st) => this.stream(run, st, target, signal)))
    clearInterval(ticker)
    s.totalTokens = s.streams.reduce((n, x) => n + x.tokens, 0)
    s.tokPerSec = 0
    s.endedAt = this.now()
    s.status = signal.aborted ? 'cancelled' : s.streams.every((x) => x.status === 'error') ? 'error' : 'done'
    if (s.status === 'error') s.error = s.streams.find((x) => x.error)?.error ?? 'Every stream failed'
    run.rev++
    this.trim()
  }

  private async stream(run: Run, st: ShowcaseStream, target: ShowcaseTarget, signal: AbortSignal): Promise<void> {
    const s = run.session
    const body = (fill: boolean): Record<string, unknown> => ({
      messages: [{ role: 'user', content: st.prompt }],
      max_tokens: s.maxTokens,
      temperature: s.temperature,
      ...thinkingFlags(s.thinking),
      ...(fill ? { min_tokens: s.maxTokens, ignore_eos: true } : {}),
    })
    const timeout = AbortSignal.timeout(STREAM_TIMEOUT_MS)
    const both = AbortSignal.any([signal, timeout])
    let first: number | null = null
    let chunks = 0
    const t0 = this.now()
    st.status = 'streaming'
    run.rev++
    const onDelta = (d: { content: string; reasoning: string; at: number }) => {
      if (first === null) {
        first = d.at
        st.ttftMs = d.at - t0
      }
      chunks++
      if (st.content.length + st.reasoning.length < TEXT_CAP) {
        st.content += d.content
        st.reasoning += d.reasoning
      }
      // a chunk carries at least one token; vLLM can batch several, so characters/4 is the floor
      st.tokens = Math.max(chunks, Math.round((st.content.length + st.reasoning.length) / 4))
      st.tokPerSec = d.at > first ? round1(((st.tokens - 1) / (d.at - first)) * 1000) : 0
      run.rev++
    }
    let r: ChatResult = await this.chat(target, body(s.fill), both, this.now, onDelta)
    // engines that don't take min_tokens / ignore_eos refuse the request: try once without them
    if (!r.ok && s.fill && r.status === 400 && chunks === 0 && !signal.aborted) r = await this.chat(target, body(false), both, this.now, onDelta)
    if (r.ok && r.completionTokens > 0) st.tokens = r.completionTokens
    if (r.ok && r.firstTokenAt !== null && r.lastTokenAt !== null && r.lastTokenAt > r.firstTokenAt) st.tokPerSec = round1(((st.tokens - 1) / (r.lastTokenAt - r.firstTokenAt)) * 1000)
    st.status = signal.aborted ? 'cancelled' : r.ok ? 'done' : 'error'
    st.error = signal.aborted ? null : r.ok ? null : timeout.aborted ? `no end after ${STREAM_TIMEOUT_MS / 60_000} min` : r.error
    run.rev++
  }

  private trim(): void {
    const done = [...this.runs.values()].filter((r) => r.session.status !== 'running').sort((a, b) => b.session.startedAt - a.session.startedAt)
    for (const r of done.slice(KEEP)) this.runs.delete(r.session.id)
  }

  /**
   * A run as events: the whole session first, then what changed every FRAME_MS, then the final session. Counts as
   * a viewer while iterated, so a watched run is never stopped as an orphan.
   */
  async *follow(id: string, opts: { aborted: () => boolean }): AsyncGenerator<ShowcaseEvent> {
    const run = this.runs.get(id)
    if (!run) return
    run.viewers++
    try {
      const s = run.session
      yield { type: 'state', session: structuredClone(s) }
      const sent = s.streams.map((x) => ({ content: x.content.length, reasoning: x.reasoning.length, key: '' }))
      let rates = s.rate.length
      let rev = run.rev
      let quietSince = this.now()
      while (!opts.aborted()) {
        if (s.status !== 'running' && rev === run.rev) break
        await new Promise((r) => setTimeout(r, FRAME_MS))
        run.seenAt = this.now()
        if (rev === run.rev) {
          if (this.now() - quietSince >= PING_MS) {
            quietSince = this.now()
            yield { type: 'ping' }
          }
          continue
        }
        rev = run.rev
        quietSince = this.now()
        const streams: ShowcaseDelta['streams'] = []
        s.streams.forEach((x, i) => {
          const was = sent[i]
          const key = `${x.status}|${x.tokens}|${x.ttftMs}|${x.tokPerSec}|${x.error}`
          if (x.content.length === was.content && x.reasoning.length === was.reasoning && key === was.key) return
          streams.push({
            i,
            ...(x.content.length > was.content ? { content: x.content.slice(was.content) } : {}),
            ...(x.reasoning.length > was.reasoning ? { reasoning: x.reasoning.slice(was.reasoning) } : {}),
            status: x.status, tokens: x.tokens, ttftMs: x.ttftMs, tokPerSec: x.tokPerSec, error: x.error,
          })
          sent[i] = { content: x.content.length, reasoning: x.reasoning.length, key }
        })
        yield {
          type: 'delta',
          delta: { status: s.status, totalTokens: s.totalTokens, tokPerSec: s.tokPerSec, peakTokPerSec: s.peakTokPerSec, rate: s.rate.slice(rates), endedAt: s.endedAt, streams },
        }
        rates = s.rate.length
      }
      if (!opts.aborted()) yield { type: 'end', session: structuredClone(s) }
    } finally {
      run.viewers--
      run.seenAt = this.now()
    }
  }
}

/** A session with a delta applied; untouched streams keep their objects, so their cards don't re-render. */
export function applyShowcaseDelta(s: ShowcaseSession, d: ShowcaseDelta): ShowcaseSession {
  const streams = [...s.streams]
  for (const x of d.streams) {
    const st = streams[x.i]
    if (!st) continue
    streams[x.i] = {
      ...st,
      content: st.content + (x.content ?? ''),
      reasoning: st.reasoning + (x.reasoning ?? ''),
      status: x.status,
      tokens: x.tokens,
      ttftMs: x.ttftMs,
      tokPerSec: x.tokPerSec,
      error: x.error,
    }
  }
  return { ...s, status: d.status, totalTokens: d.totalTokens, tokPerSec: d.tokPerSec, peakTokPerSec: d.peakTokPerSec, endedAt: d.endedAt, rate: d.rate.length ? [...s.rate, ...d.rate] : s.rate, streams }
}
