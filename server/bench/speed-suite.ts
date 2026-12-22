import { createHash, randomBytes } from 'node:crypto'
import type { SpeedSuiteResult } from '../../src/lib/leaderboard-merge.ts'
import { median, type StreamResult } from './client.ts'

/**
 * The standard speed suite: a line-for-line port of the engine playbook's `api_gates.py bench`, so SparkMan's
 * numbers and the script's are the same measurement, then one more decode: prose at temperature 1. Code at
 * temperature 0 is where drafted tokens are easiest to guess; prose at 1 is closer to chat.
 *
 * - Coherence: the greedy reply's sha256 (first 12 hex) per workload.
 * - Decode: for each temperature, workload and stream count, `reps` rounds of `streams` concurrent requests (prompt
 *   `<workload> (variant i)`, seed `100*rep + i`); a stream's rate is (completion tokens - 1) / (last token - first
 *   token); a round's figure is the sum over its streams; the result is the median over rounds.
 * - Cold prefill: a random 16-hex nonce first so nothing comes from the prompt cache, word filler, a one-line ask,
 *   16 tokens; rate = (prompt - cached) / time to first token; median over rounds.
 *
 * Requests carry exactly the script's fields (model, messages, max_tokens, temperature, seed, stream, usage); no
 * thinking switch, so the server's default applies, as in the script.
 */

export const WORKLOADS = {
  prose: 'Write a long, detailed essay about the history of bridges, with many specific examples.',
  code: 'Write a complete Python module implementing an LRU cache, a trie and a binary heap, with docstrings and tests.',
  count: 'Count from 1 to 400, one number per line, nothing else.',
} as const
export type Workload = keyof typeof WORKLOADS

export interface SpeedSuiteOptions {
  streams: number[]
  /** each is run with every workload */
  temperatures: number[]
  /** prose alone is also decoded at this temperature, after the rest; null leaves it out (then this is the script's bench) */
  proseTemperature: number | null
  tokens: number
  reps: number
  /** prompt sizes in tokens; sizes that don't fit the window are skipped */
  prefill: number[]
  /** the served window, 0 = unknown (nothing skipped) */
  contextLength: number
}

export const SPEED_DEFAULTS: SpeedSuiteOptions = { streams: [1, 2, 4], temperatures: [0, 0.7], proseTemperature: 1, tokens: 256, reps: 3, prefill: [2048, 8192, 32768], contextLength: 0 }
/** Suite 1 was the script's bench alone; its figures and suite 2's are the same measurement. */
export const SPEED_CLIENT = 'SparkMan speed suite 2 (port of api_gates.py bench, plus prose at T=1)'

/** One streamed chat request with the given body (model is added by the caller). */
export type ChatFn = (body: Record<string, unknown>) => Promise<StreamResult>

const sha = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 12)

/** A stream's decode rate as the script computes it. */
export function streamRate(r: Pick<StreamResult, 'completionTokens' | 'firstTokenAt' | 'lastTokenAt'>): number {
  const n = r.completionTokens
  if (r.firstTokenAt === null || r.lastTokenAt === null || r.lastTokenAt <= r.firstTokenAt) return 0
  return (n - 1) / ((r.lastTokenAt - r.firstTokenAt) / 1000)
}

const WORDS = 'river stone market window garden letter engine valley winter harbor signal candle'.split(' ')

/** int(0.8 * tokens) words from a fixed list, seeded (the script's filler; the same words count, not the same order). */
export function filler(tokens: number, seed: number): string {
  let state = (seed * 2654435761 + 0x9e3779b9) >>> 0
  const out: string[] = []
  for (let i = 0; i < Math.floor(tokens * 0.8); i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    out.push(WORDS[(state >>> 8) % WORDS.length])
  }
  return out.join(' ')
}

export interface SpeedProgress {
  done: number
  total: number
  stage: string
}

/** Temperature and workload of each decode, in the order they run. */
function decodes(o: SpeedSuiteOptions): { temperature: number; workload: Workload }[] {
  const all = o.temperatures.flatMap((temperature) => (Object.keys(WORKLOADS) as Workload[]).map((workload) => ({ temperature, workload })))
  return o.proseTemperature === null ? all : [...all, { temperature: o.proseTemperature, workload: 'prose' }]
}

export function speedSteps(o: SpeedSuiteOptions): number {
  const fit = o.prefill.filter((s) => !o.contextLength || s + 64 <= o.contextLength)
  return Object.keys(WORKLOADS).length + (decodes(o).length * o.streams.length + fit.length) * o.reps
}

export async function runSpeedSuite(
  chat: ChatFn, opts: Partial<SpeedSuiteOptions> = {}, signal?: AbortSignal, onProgress?: (p: SpeedProgress) => void,
): Promise<SpeedSuiteResult & { skipped: number[]; settings: SpeedSuiteOptions }> {
  const o = { ...SPEED_DEFAULTS, ...opts }
  const total = speedSteps(o)
  let done = 0
  const step = (stage: string, n = 1) => {
    done += n
    onProgress?.({ done, total, stage })
  }
  const check = (r: StreamResult, what: string) => {
    if (signal?.aborted) throw new Error('cancelled')
    if (!r.ok) throw new Error(`${what}: ${r.error ?? 'request failed'}`)
    return r
  }
  const body = (content: string, maxTokens: number, temperature = 0, seed = 7) => ({
    messages: [{ role: 'user', content }], max_tokens: maxTokens, temperature, seed,
  })

  const coherence: Record<string, string> = {}
  for (const [w, p] of Object.entries(WORKLOADS)) {
    const r = check(await chat(body(p, o.tokens)), `coherence ${w}`)
    coherence[w] = sha(r.reasoning + r.text)
    step(`Coherence · ${w}`)
  }

  const decode: SpeedSuiteResult['decode'] = []
  for (const { temperature, workload: w } of decodes(o)) {
    for (const s of o.streams) {
      const reps: number[] = []
      for (let rep = 0; rep < o.reps; rep++) {
        const rs = await Promise.all(Array.from({ length: s }, (_, i) => chat(body(`${WORKLOADS[w]} (variant ${i})`, o.tokens, temperature, 100 * rep + i))))
        rs.forEach((r) => check(r, `decode T=${temperature} ${w} x${s}`))
        reps.push(rs.reduce((a, r) => a + streamRate(r), 0))
        step(`Decode T=${temperature} · ${w} · ${s} stream${s > 1 ? 's' : ''} · rep ${rep + 1} of ${o.reps}`)
      }
      const tokS = median(reps)
      decode.push({ temperature, workload: w, streams: s, tokS, perStream: tokS / s, reps })
    }
  }

  const fit = o.prefill.filter((size) => !o.contextLength || size + 64 <= o.contextLength)
  const skipped = o.prefill.filter((size) => !fit.includes(size))
  const prefill: SpeedSuiteResult['prefill'] = []
  for (const size of fit) {
    const rows: { tokS: number; ttftS: number; prompt: number; cached: number }[] = []
    for (let rep = 0; rep < o.reps; rep++) {
      const nonce = `[${randomBytes(8).toString('hex')}] `
      const r = check(await chat(body(`${nonce}${filler(size, rep)}\nSummarize the text above in one line.`, 16)), `prefill ${size}`)
      const ttftS = ((r.firstTokenAt ?? r.endedAt) - r.startedAt) / 1000
      const prompt = r.promptTokens || size
      rows.push({ tokS: (prompt - r.cachedTokens) / Math.max(0.001, ttftS), ttftS, prompt, cached: r.cachedTokens })
      step(`Prefill ${Math.round(size / 1024)}K · rep ${rep + 1} of ${o.reps}`)
    }
    prefill.push({ size, tokS: median(rows.map((x) => x.tokS)), ttftS: median(rows.map((x) => x.ttftS)), prompt: rows[0].prompt, cached: rows[0].cached })
  }
  return { coherence, decode, prefill, skipped, settings: o }
}

/** The settings line stored with the result. */
export function speedWorkload(o: SpeedSuiteOptions): string {
  return `decode ${o.streams.join('/')} streams x T ${o.temperatures.join('/')} x prose/code/count${o.proseTemperature === null ? '' : ` and T ${o.proseTemperature} x prose`}, ${o.tokens} tokens, distinct prompts, the server's default thinking, median of ${o.reps}; cold prefill ${o.prefill.map((s) => `${Math.round(s / 1024)}K`).join('/')} with a nonce, 16 tokens, median of ${o.reps}`
}
