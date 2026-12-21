import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ShowcaseDelta, ShowcaseSession } from '../../src/api/types.ts'
import { checkShowcaseInput, createShowcase, type ShowcaseEvent, type ShowcaseManager } from './showcase.ts'

/** A fake engine: streams `words` one chunk each, refuses min_tokens with a 400 when `refuseFill`. */
let server: Server
let base = ''
let refuseFill = false
let bodies: Record<string, unknown>[] = []
const words = ['alpha ', 'beta ', 'gamma ', 'delta']

const readBody = (req: IncomingMessage) =>
  new Promise<Record<string, unknown>>((resolve) => {
    let s = ''
    req.on('data', (c) => (s += c))
    req.on('end', () => resolve(JSON.parse(s || '{}')))
  })

beforeEach(async () => {
  refuseFill = false
  bodies = []
  server = createServer(async (req, res) => {
    const body = await readBody(req)
    bodies.push(body)
    if (refuseFill && 'ignore_eos' in body) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end('{"error":"unknown field ignore_eos"}')
      return
    }
    const slow = String((body.messages as { content: string }[])[0].content).includes('slow')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const w of words) {
      if (res.destroyed) return
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`)
      await new Promise((r) => setTimeout(r, slow ? 400 : 20))
    }
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }], usage: { prompt_tokens: 5, completion_tokens: 4 } })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})
afterEach(() => new Promise<void>((r) => server.close(() => r())))

const manager = () => createShowcase(() => ({ baseUrl: base, model: 'm', label: 'Test model', nodeIds: ['n1'] }))
const input = (over: Record<string, unknown> = {}) => ({ deploymentId: 'd1', route: 'engine', prompts: ['one', 'two', 'three'], maxTokens: 64, temperature: 0.7, thinking: false, fill: true, ...over }) as never

async function collect(m: ShowcaseManager, id: string): Promise<ShowcaseEvent[]> {
  const out: ShowcaseEvent[] = []
  for await (const e of m.follow(id, { aborted: () => false })) out.push(e)
  return out
}

/** Replays a run's events the way the page does. */
function replay(events: ShowcaseEvent[]): ShowcaseSession {
  let s = (events[0] as { session: ShowcaseSession }).session
  for (const e of events.slice(1)) {
    if (e.type === 'end') s = e.session
    if (e.type !== 'delta') continue
    const d: ShowcaseDelta = e.delta
    s = { ...s, status: d.status, totalTokens: d.totalTokens, rate: [...s.rate, ...d.rate] }
    for (const x of d.streams) {
      const st = s.streams[x.i]
      s.streams[x.i] = { ...st, content: st.content + (x.content ?? ''), reasoning: st.reasoning + (x.reasoning ?? ''), status: x.status, tokens: x.tokens }
    }
  }
  return s
}

describe('showcase', () => {
  it('streams every prompt at once and ends with the engine token counts', async () => {
    const m = manager()
    const s = m.start(input())
    const events = await collect(m, s.id)
    expect(events[0].type).toBe('state')
    expect(events.at(-1)!.type).toBe('end')
    const end = (events.at(-1) as { session: ShowcaseSession }).session
    expect(end.status).toBe('done')
    expect(end.streams.map((x) => [x.status, x.content, x.tokens])).toEqual(Array(3).fill(['done', 'alpha beta gamma delta', 4]))
    expect(end.totalTokens).toBe(12)
    expect(end.streams.every((x) => x.ttftMs !== null)).toBe(true)
    // the deltas alone rebuild the same text
    expect(replay(events.slice(0, -1)).streams.map((x) => x.content)).toEqual(Array(3).fill('alpha beta gamma delta'))
    expect(bodies[0]).toMatchObject({ max_tokens: 64, min_tokens: 64, ignore_eos: true, stream: true, model: 'm' })
    m.stop()
  })

  it('drops min_tokens and ignore_eos once when the engine refuses them', async () => {
    refuseFill = true
    const m = manager()
    const s = m.start(input({ prompts: ['one'] }))
    const end = (await collect(m, s.id)).at(-1) as { session: ShowcaseSession }
    expect(end.session.status).toBe('done')
    expect(bodies.map((b) => 'ignore_eos' in b)).toEqual([true, false])
    m.stop()
  })

  it('cancels a run, and allows one run per model at a time', async () => {
    const m = manager()
    const s = m.start(input({ prompts: ['slow one', 'slow two'] }))
    expect(() => m.start(input())).toThrow(/already running/)
    const done = collect(m, s.id)
    await new Promise((r) => setTimeout(r, 300))
    m.cancel(s.id)
    const end = (await done).at(-1) as { session: ShowcaseSession }
    expect(end.session.status).toBe('cancelled')
    expect(end.session.streams.every((x) => x.status === 'cancelled')).toBe(true)
    expect(m.start(input({ prompts: ['one'] })).status).toBe('running')
    m.stop()
  })

  it('checks its input', () => {
    expect(checkShowcaseInput({ ...(input() as object), prompts: [] })).toMatch(/prompts/)
    expect(checkShowcaseInput({ ...(input() as object), maxTokens: 99_999 })).toMatch(/maxTokens/)
    expect(checkShowcaseInput({ ...(input() as object), route: 'nope' } as never)).toMatch(/route/)
    expect(checkShowcaseInput({ ...(input() as object), prompts: ['  hi  '] })).toMatchObject({ prompts: ['hi'] })
  })
})
