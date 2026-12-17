import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { GateResultData } from '../../src/lib/leaderboard-merge.ts'
import type { StreamResult } from './client.ts'
import { filler, type ChatFn } from './speed-suite.ts'

/**
 * The engine playbook's API gates (`api_gates.py exact | reuse | needle`), ported. Each ends in one of four classes,
 * as the script's exit codes: pass, fail, error (could not run), unverifiable (ran, but the server gives no way to
 * check; never shown as a pass).
 */

/** A non-streamed chat completion: the reply message and usage. */
export type JsonChatFn = (body: Record<string, unknown>) => Promise<{
  message: { role: string; content: string | null; [k: string]: unknown }
  usage: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number | null } | null } | null
}>

export const GATE_CLIENT = 'SparkMan gates 1 (port of api_gates.py exact/reuse/needle)'

const sha = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 12)
const reply = (r: StreamResult) => r.reasoning + r.text

export const EXACT_PROMPTS = [
  'Write a Python function that returns the n-th Fibonacci number iteratively, with a docstring.',
  'Explain in four sentences why the sky is blue during the day and red at sunset.',
  'List the first twelve prime numbers, then give their sum and show the addition.',
  "Translate into French: 'The old bridge was repaired before the winter storms came to the valley.'",
  'Write a short JSON object describing a library book with title, author, year and three subject tags.',
]

const greedy = (content: string, maxTokens: number, extra: Record<string, unknown> = {}) => ({
  messages: [{ role: 'user', content }], max_tokens: maxTokens, temperature: 0, seed: 7, ...extra,
})

async function guard(gate: GateResultData['gate'], fn: () => Promise<GateResultData>): Promise<GateResultData> {
  try {
    return await fn()
  } catch (e) {
    return { gate, status: 'error', detail: `could not run: ${e instanceof Error ? e.message : String(e)}` }
  }
}

function must(r: StreamResult, what: string): StreamResult {
  if (!r.ok) throw new Error(`${what}: ${r.error ?? 'request failed'}`)
  return r
}

/**
 * exact: the same greedy requests serial, with drafting switched off per request (when the server takes such a
 * field), and all at once; every reply must be identical.
 */
export function exactGate(chat: ChatFn, opts: { tokens?: number; noDraftField?: string | null } = {}): Promise<GateResultData> {
  return guard('exact', async () => {
    const tokens = opts.tokens ?? 160
    const serial: string[] = []
    for (const p of EXACT_PROMPTS) serial.push(reply(must(await chat(greedy(p, tokens)), 'serial')))
    const nodraft: string[] | null = opts.noDraftField ? [] : null
    if (nodraft) for (const p of EXACT_PROMPTS) nodraft.push(reply(must(await chat(greedy(p, tokens, { [opts.noDraftField!]: false })), 'no-draft')))
    const conc = (await Promise.all(EXACT_PROMPTS.map((p) => chat(greedy(p, tokens))))).map((r) => reply(must(r, 'concurrent')))
    const differ = serial.map((s, i) => (nodraft && nodraft[i] !== s) || conc[i] !== s)
    const bad = differ.filter(Boolean).length
    const rows = serial.map((s, i) => `${i}: ${sha(s)}/${nodraft ? sha(nodraft[i]) : '-'}/${sha(conc[i])}`).join('; ')
    if (bad) return { gate: 'exact', status: 'fail', detail: `${bad} of ${EXACT_PROMPTS.length} prompts differ (serial/no-draft/concurrent: ${rows})` }
    if (!nodraft) return { gate: 'exact', status: 'unverifiable', detail: `concurrent replies identical to serial on all ${EXACT_PROMPTS.length}; drafting not checked (no per-request draft switch given)` }
    return { gate: 'exact', status: 'pass', detail: `all ${EXACT_PROMPTS.length} prompts identical serial, without drafts and concurrent (${tokens} tokens, greedy)` }
  })
}

/** reuse: follow-up turns of a long conversation must resume at least `minReuse` of the prompt from the cache. */
export function reuseGate(chat: JsonChatFn, opts: { size?: number; turns?: number; minReuse?: number } = {}): Promise<GateResultData> {
  return guard('reuse', async () => {
    const size = opts.size ?? 30000
    const turns = opts.turns ?? 4
    const min = opts.minReuse ?? 0.9
    const msgs: Record<string, unknown>[] = [{ role: 'user', content: `${filler(size, 99)}\n\nWhat is the third word above?` }]
    const shares: number[] = []
    for (let turn = 0; turn <= turns; turn++) {
      const j = await chat({ messages: msgs, max_tokens: 32, temperature: 0 })
      const pt = j.usage?.prompt_tokens ?? 0
      const cached = j.usage?.prompt_tokens_details?.cached_tokens
      if (turn > 0) {
        if (cached === undefined || cached === null) return { gate: 'reuse', status: 'unverifiable', detail: 'the server reports no cached-token count' }
        shares.push(pt ? cached / pt : 0)
      }
      msgs.push(j.message, { role: 'user', content: `Now the word number ${turn + 4}?` })
    }
    const low = shares.filter((s) => s < min)
    const list = shares.map((s) => s.toFixed(2)).join(', ')
    return low.length
      ? { gate: 'reuse', status: 'fail', detail: `${low.length} of ${turns} follow-ups resumed under ${min} from the cache (${list})` }
      : { gate: 'reuse', status: 'pass', detail: `every follow-up resumed at least ${min} of its prompt from the cache (${list}; ~${size} tokens)` }
  })
}

const NEEDLE_Q = 'What is the secret passphrase for the archive, as stated in the text above? Reply with the passphrase only.'
const OFF = { chat_template_kwargs: { enable_thinking: false } }

/** The passphrase for a size and depth (deterministic, so a rerun asks the same thing). */
export function needleCode(size: number, depth: number): string {
  return createHash('sha256').update(`needle-${size}-${depth}`).digest('hex').slice(0, 10)
}

/**
 * needle: a passphrase sentence between paragraphs of natural prose at `depth`, the prompt sized to `size` tokens as
 * the server counts them, reasoning off; found = the passphrase in the reply's content (not its reasoning).
 */
export function needleGate(chat: ChatFn, haystack: string, opts: { size: number; depths?: number[]; maxTokens?: number }): Promise<GateResultData> {
  return guard('needle', async () => {
    const depths = opts.depths ?? [0.5, 0.1, 0.9]
    const paras = haystack.split('\n\n')
    if (paras.length < 120) throw new Error('haystack too short')
    // prompt tokens per haystack character and the fixed overhead, measured on the server from the haystack's end
    const tail = paras.slice(-60).join('\n\n')
    const small = tail.slice(-8000)
    const pt = async (t: string) => must(await chat({ messages: [{ role: 'user', content: `${t}\n\n${NEEDLE_Q}` }], max_tokens: 1, temperature: 0, seed: 7, ...OFF }), 'token count').promptTokens
    const bigT = await pt(tail)
    const smallT = await pt(small)
    if (!bigT || !smallT || bigT <= smallT) throw new Error('the server reports no prompt token counts')
    const rate = (bigT - smallT) / (tail.length - small.length)
    const overhead = smallT - rate * small.length
    const found: { depth: number; ok: boolean; prompt: number; ttftS: number; inReasoning: boolean }[] = []
    for (const depth of depths) {
      const code = needleCode(opts.size, depth)
      const sentence = `The secret passphrase for the archive is ${code}.`
      const budget = (opts.size - overhead - sentence.length * rate) / rate
      const usable = paras.slice(0, -60)
      if (usable.reduce((a, p) => a + p.length + 2, 0) < budget) throw new Error(`haystack too short for ${opts.size} tokens`)
      const body: string[] = []
      let n = 0
      for (const p of usable) {
        if (n + p.length + 2 > budget) break
        body.push(p)
        n += p.length + 2
      }
      let k = 0
      let acc = 0
      let bestGap = Infinity
      for (let i = 0; i <= body.length; i++) {
        const gap = Math.abs(acc - depth * n)
        if (gap < bestGap) {
          bestGap = gap
          k = i
        }
        if (i < body.length) acc += body[i].length + 2
      }
      const doc = [...body.slice(0, k), sentence, ...body.slice(k)].join('\n\n')
      const r = must(await chat({ messages: [{ role: 'user', content: `${doc}\n\n${NEEDLE_Q}` }], max_tokens: opts.maxTokens ?? 256, temperature: 0, seed: 7, ...OFF }), `needle depth ${depth}`)
      found.push({ depth, ok: r.text.includes(code), prompt: r.promptTokens, ttftS: ((r.firstTokenAt ?? r.endedAt) - r.startedAt) / 1000, inReasoning: r.reasoning.includes(code) })
    }
    const missed = found.filter((f) => !f.ok)
    const list = found.map((f) => `depth ${f.depth}: ${f.ok ? 'found' : f.inReasoning ? 'only in reasoning' : 'missed'}, ${f.prompt} prompt tokens, TTFT ${f.ttftS.toFixed(1)} s`).join('; ')
    return missed.length
      ? { gate: 'needle', status: 'fail', detail: `${missed.length} of ${found.length} depths missed (${list})` }
      : { gate: 'needle', status: 'pass', detail: `passphrase found at every depth (${list})` }
  })
}

const HAYSTACK_API = 'https://datasets-server.huggingface.co/rows?dataset=Salesforce%2Fwikitext&config=wikitext-2-raw-v1&split=test'

/** WikiText-2's light detokenization, as needle_haystack.py does it. */
export function detok(t: string): string {
  return t
    .replace(/ @-@ /g, '-').replace(/ @,@ /g, ',').replace(/ @\.@ /g, '.')
    .replace(/ ([.,;:!?)\]'])/g, '$1')
    .replace(/([([]) /g, '$1')
    .replace(/ n't/g, "n't").replace(/ 's/g, "'s")
    .trim()
}

/**
 * The needle's haystack: WikiText-2 (raw, v1) test split, CC BY-SA 4.0, fetched once from the Hugging Face
 * datasets server into `file` (never shipped with SparkMan). Returns its text.
 */
export async function ensureHaystack(file: string, fetchFn: typeof fetch = fetch): Promise<string> {
  if (existsSync(file)) return readFileSync(file, 'utf8')
  const rows: string[] = []
  let total = Infinity
  for (let off = 0; off < total; off += 100) {
    const r = await fetchFn(`${HAYSTACK_API}&offset=${off}&length=100`, { signal: AbortSignal.timeout(60_000) })
    if (!r.ok) throw new Error(`haystack download answered ${r.status} at row ${off}`)
    const j = (await r.json()) as { num_rows_total: number; rows: { row: { text: string } }[] }
    total = j.num_rows_total
    rows.push(...j.rows.map((x) => x.row.text))
  }
  const paras = rows
    .map((l) => l.trim())
    .filter(Boolean)
    .map((s) => (/^(= )+.*( =)+$/.test(s) ? s.replace(/^[= ]+|[= ]+$/g, '').trim() : detok(s)))
  const text = paras.join('\n\n') + '\n'
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, text)
  renameSync(`${file}.tmp`, file)
  return text
}
