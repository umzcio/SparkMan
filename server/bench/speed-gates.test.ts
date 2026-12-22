// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { StreamResult } from './client.ts'
import { EXACT_PROMPTS, detok, exactGate, needleCode, needleGate, reuseGate, type JsonChatFn } from './gates.ts'
import { SPEED_DEFAULTS, WORKLOADS, filler, runSpeedSuite, speedSteps, speedWorkload, streamRate, type ChatFn } from './speed-suite.ts'

function result(over: Partial<StreamResult>): StreamResult {
  return {
    ok: true, status: 200, error: null, startedAt: 0, firstTokenAt: 100, lastTokenAt: 1100, endedAt: 1100, text: 'ok', reasoning: '',
    promptTokens: 10, cachedTokens: 0, completionTokens: 256, finishReason: 'length', ...over,
  }
}
const contentOf = (b: Record<string, unknown>) => ((b.messages as { content: string }[]).at(-1)?.content ?? '') as string

describe('speed suite (api_gates.py bench formula)', () => {
  it("a stream's rate is (tokens - 1) / (last - first token)", () => {
    expect(streamRate({ completionTokens: 256, firstTokenAt: 1000, lastTokenAt: 6100 })).toBeCloseTo(50, 6)
    expect(streamRate({ completionTokens: 256, firstTokenAt: null, lastTokenAt: null })).toBe(0)
  })

  it('decode = median over reps of the sum of per-stream rates; prefill = median of (prompt - cached) / TTFT', async () => {
    const bodies: Record<string, unknown>[] = []
    // every stream: 256 tokens; first-to-last span depends on temperature, stream count (from the variant) and seed (rep)
    const chat: ChatFn = async (b) => {
      bodies.push(b)
      const c = contentOf(b)
      if (b.max_tokens === 16) {
        const size = c.split(' ').length
        return result({ startedAt: 0, firstTokenAt: 2000 + (b.seed === 7 ? 0 : 0), promptTokens: Math.round(size / 0.8), cachedTokens: 50 })
      }
      const rep = Math.floor(Number(b.seed) / 100)
      const span = 5100 + rep * 100 + (b.temperature === 0.7 ? 1000 : b.temperature === 1 ? 3000 : 0)
      return result({ firstTokenAt: 0, lastTokenAt: span, text: c })
    }
    const steps: number[] = []
    const r = await runSpeedSuite(chat, { prefill: [2048, 8192], streams: [1, 4] }, undefined, (p) => steps.push(p.done))
    expect(steps.at(-1)).toBe(speedSteps({ streams: [1, 4], temperatures: [0, 0.7], proseTemperature: 1, tokens: 256, reps: 3, prefill: [2048, 8192], contextLength: 0 }))
    // 3 coherence replies, 7 decodes (T 0 and 0.7 x three workloads, then prose at 1) x 2 stream counts x 3 reps, 2 prompt sizes x 3
    expect(steps.at(-1)).toBe(3 + 7 * 2 * 3 + 2 * 3)
    const d1 = r.decode.find((d) => d.temperature === 0 && d.workload === 'code' && d.streams === 1)!
    // reps: 255/5.1, 255/5.2, 255/5.3 → median 255/5.2
    expect(d1.tokS).toBeCloseTo(255 / 5.2, 4)
    const d4 = r.decode.find((d) => d.temperature === 0 && d.workload === 'code' && d.streams === 4)!
    expect(d4.tokS).toBeCloseTo((4 * 255) / 5.2, 4)
    expect(d4.perStream).toBeCloseTo(255 / 5.2, 4)
    expect(r.decode.find((d) => d.temperature === 0.7 && d.streams === 1)!.tokS).toBeCloseTo(255 / 6.2, 4)
    // prose at T=1 comes after everything the script measures, and only prose
    expect(r.decode.slice(12).map((d) => [d.temperature, d.workload, d.streams])).toEqual([[1, 'prose', 1], [1, 'prose', 4]])
    expect(r.decode[12].tokS).toBeCloseTo(255 / 8.2, 4)
    expect(r.decode).toHaveLength(2 * 3 * 2 + 2)
    const p8 = r.prefill.find((p) => p.size === 8192)!
    expect(p8.ttftS).toBe(2)
    expect(p8.tokS).toBeCloseTo((Math.round(Math.floor(8192 * 0.8 + 7) / 0.8) - 50) / 2, 0)
    // request bodies carry the script's fields: variant per stream, seed 100*rep + i, no thinking switch
    const d = bodies.filter((b) => contentOf(b).startsWith(WORKLOADS.count) && b.temperature === 0.7)
    expect(d.map((b) => b.seed)).toEqual([0, 100, 200, 0, 1, 2, 3, 100, 101, 102, 103, 200, 201, 202, 203])
    expect(contentOf(d[4])).toBe(`${WORKLOADS.count} (variant 1)`)
    expect(bodies.every((b) => !('chat_template_kwargs' in b))).toBe(true)
    const pre = bodies.filter((b) => b.max_tokens === 16)
    expect(pre.every((b) => /^\[[0-9a-f]{16}\] /.test(contentOf(b)))).toBe(true)
    expect(new Set(pre.map((b) => contentOf(b).slice(0, 19))).size).toBe(pre.length)
    expect(Object.keys(r.coherence ?? {})).toEqual(['prose', 'code', 'count'])
  })

  it("without prose at T=1 it is the script's bench, request for request", async () => {
    const run = async (proseTemperature: number | null) => {
      const sent: unknown[] = []
      const r = await runSpeedSuite(async (b) => { sent.push([b.temperature, b.seed, b.max_tokens, contentOf(b).slice(0, 40)]); return result({}) }, { proseTemperature, prefill: [] })
      return { sent, decode: r.decode }
    }
    const [script, suite] = [await run(null), await run(1)]
    expect(script.decode).toHaveLength(2 * 3 * 3)
    expect(suite.sent.slice(0, script.sent.length)).toEqual(script.sent)
    expect(suite.sent.slice(script.sent.length)).toHaveLength((1 + 2 + 4) * 3)
    expect(speedWorkload({ ...SPEED_DEFAULTS, proseTemperature: null })).toContain('x prose/code/count, 256 tokens')
    expect(speedWorkload(SPEED_DEFAULTS)).toContain('T 0/0.7 x prose/code/count and T 1 x prose, 256 tokens')
  })

  it('skips prefill sizes over the window and stops on a failed request', async () => {
    const chat: ChatFn = async () => result({})
    const r = await runSpeedSuite(chat, { prefill: [2048, 32768], contextLength: 8192, streams: [1], temperatures: [0], reps: 1 })
    expect(r.skipped).toEqual([32768])
    expect(r.prefill.map((p) => p.size)).toEqual([2048])
    const bad: ChatFn = async () => result({ ok: false, error: '500 boom' })
    await expect(runSpeedSuite(bad, { reps: 1 })).rejects.toThrow(/coherence prose: 500 boom/)
  })

  it('filler gives int(0.8 n) words from the fixed list', () => {
    expect(filler(1000, 3).split(' ')).toHaveLength(800)
    expect(filler(1000, 3)).toBe(filler(1000, 3))
    expect(filler(1000, 3)).not.toBe(filler(1000, 4))
  })
})

describe('exact gate', () => {
  const steady: ChatFn = async (b) => result({ text: `reply to ${contentOf(b)}` })

  it('passes identical serial, no-draft and concurrent replies', async () => {
    const g = await exactGate(steady, { noDraftField: 'draft' })
    expect(g.status).toBe('pass')
  })

  it('without a per-request draft switch it is unverifiable, never a pass', async () => {
    expect((await exactGate(steady)).status).toBe('unverifiable')
  })

  it('FAILS when one concurrent reply differs (negative control)', async () => {
    let inFlight = 0
    const racy: ChatFn = async (b) => {
      inFlight++
      await new Promise((r) => setTimeout(r, 1))
      const crowded = inFlight > 1 && contentOf(b) === EXACT_PROMPTS[2]
      inFlight--
      return result({ text: crowded ? 'different' : `reply to ${contentOf(b)}` })
    }
    const g = await exactGate(racy, { noDraftField: 'draft' })
    expect(g.status).toBe('fail')
    expect(g.detail).toMatch(/^1 of 5 prompts differ/)
  })

  it('FAILS when drafting changes a reply (negative control)', async () => {
    const drafty: ChatFn = async (b) => result({ text: b.draft === false && contentOf(b) === EXACT_PROMPTS[0] ? 'x' : `reply to ${contentOf(b)}` })
    expect((await exactGate(drafty, { noDraftField: 'draft' })).status).toBe('fail')
  })

  it('a server that errors is "could not run"', async () => {
    expect((await exactGate(async () => result({ ok: false, error: 'connection refused' }))).status).toBe('error')
  })
})

describe('reuse gate', () => {
  const server = (share: number | null): JsonChatFn => {
    let turn = 0
    return async () => {
      const pt = 30000 + turn * 40
      const cached = turn === 0 ? 0 : share === null ? undefined : Math.floor(pt * share)
      turn++
      return { message: { role: 'assistant', content: 'word' }, usage: { prompt_tokens: pt, prompt_tokens_details: cached === undefined ? null : { cached_tokens: cached } } }
    }
  }
  it('passes at 0.95 resumed', async () => expect((await reuseGate(server(0.95))).status).toBe('pass'))
  it('FAILS at 0.5 resumed (negative control)', async () => {
    const g = await reuseGate(server(0.5))
    expect(g.status).toBe('fail')
    expect(g.detail).toMatch(/4 of 4 follow-ups/)
  })
  it('a server that reports no cached count is unverifiable', async () => expect((await reuseGate(server(null))).status).toBe('unverifiable'))
})

describe('needle gate', () => {
  const haystack = Array.from({ length: 3000 }, (_, i) => `Paragraph ${i} ${'lorem ipsum dolor sit amet '.repeat(8)}`).join('\n\n')
  /** counts one token per 4 characters and answers with whatever passphrase the prompt holds */
  const server = (answer: 'content' | 'reasoning' | 'wrong', counts = true): ChatFn => async (b) => {
    const c = contentOf(b)
    const m = /passphrase for the archive is ([0-9a-f]{10})\./.exec(c)
    const code = m?.[1] ?? ''
    return result({
      promptTokens: counts ? Math.round(c.length / 4) + 20 : 0,
      text: answer === 'content' ? code : 'I could not find it',
      reasoning: answer === 'reasoning' ? `the code is ${code}` : '',
    })
  }

  it('passes when the reply content holds the passphrase at every depth, sized as the server counts', async () => {
    const g = await needleGate(server('content'), haystack, { size: 20000 })
    expect(g.status).toBe('pass')
    expect(g.detail).toMatch(/depth 0.5: found, 19\d{3} prompt tokens/)
  })

  it('FAILS when the reply misses it, or has it only in reasoning (negative controls)', async () => {
    expect((await needleGate(server('wrong'), haystack, { size: 20000 })).status).toBe('fail')
    const r = await needleGate(server('reasoning'), haystack, { size: 20000 })
    expect(r.status).toBe('fail')
    expect(r.detail).toMatch(/only in reasoning/)
  })

  it('could not run without prompt token counts or with too short a haystack', async () => {
    expect((await needleGate(server('content', false), haystack, { size: 20000 })).status).toBe('error')
    expect((await needleGate(server('content'), haystack, { size: 10_000_000 })).detail).toMatch(/too short/)
  })

  it('the passphrase is fixed per size and depth', () => {
    expect(needleCode(260000, 0.5)).toBe(needleCode(260000, 0.5))
    expect(needleCode(260000, 0.5)).not.toBe(needleCode(260000, 0.1))
  })

  it('detokenizes WikiText the way needle_haystack.py does', () => {
    expect(detok(' The 2 @-@ year @,@ old ( test ) wasn \'t it \'s , ok . ')).toBe("The 2-year,old (test) wasn't it's, ok.")
  })
})
