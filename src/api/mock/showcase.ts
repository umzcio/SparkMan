import type { Deployment, ShowcaseInput, ShowcaseSession, ShowcaseStreamHandlers } from '../types'
import { ShowcaseManager, type ChatFn } from '@/lib/showcase'
import { SimError } from './simulator'

const WORDS = (
  'the a an of to in on for with as by from at into over under while when after before because so and but or ' +
  'model token memory cache stream request batch decode prefill engine node replica gateway queue scheduler kernel ' +
  'river bakery lighthouse harbor forest library orchestra garden market station winter morning evening island ' +
  'quickly slowly carefully quietly steadily brightly warm cold long short new old small large busy calm ' +
  'runs keeps moves builds reads writes sends holds turns grows waits starts finishes carries follows'
).split(' ')

/** A made-up engine: words at 18–45 tok/s per stream after a short first-token wait, reasoning first when thinking is on. */
const fakeChat: ChatFn = (_target, body, signal, now, onDelta) =>
  new Promise((resolve) => {
    const max = Number(body.max_tokens) || 256
    const thinking = (body.chat_template_kwargs as { enable_thinking?: boolean } | undefined)?.enable_thinking === true
    const rate = 18 + Math.random() * 27
    const reasoningTokens = thinking ? Math.round(max * 0.25) : 0
    // without "fill", some streams stop early, as real models do
    const length = 'min_tokens' in body ? max : Math.round(max * (0.55 + Math.random() * 0.45))
    let n = 0
    // each stream its own word sequence, seeded from its prompt
    let seed = [...JSON.stringify(body.messages)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)
    const word = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return WORDS[seed % WORDS.length]
    }
    let first: number | null = null
    let last: number | null = null
    let timer: ReturnType<typeof setTimeout>
    const end = (ok: boolean) =>
      resolve({ ok, status: ok ? 200 : 0, error: ok ? null : 'cancelled', firstTokenAt: first, lastTokenAt: last, completionTokens: n })
    const tick = () => {
      if (signal.aborted) return end(false)
      const burst = 1 + Math.floor(Math.random() * 3)
      let text = ''
      for (let k = 0; k < burst && n < length; k++, n++) text += (n % 14 === 13 ? '.\n' : ' ') + word()
      const at = now()
      first ??= at
      last = at
      onDelta({ content: n > reasoningTokens ? text : '', reasoning: n <= reasoningTokens ? text : '', at })
      if (n >= length) return end(true)
      timer = setTimeout(tick, (burst / rate) * 1000)
    }
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      end(false)
    })
    timer = setTimeout(tick, 150 + Math.random() * 500)
  })

export class MockShowcase {
  private manager: ShowcaseManager

  constructor(deployments: () => Deployment[]) {
    this.manager = new ShowcaseManager((id, route) => {
      const d = deployments().find((x) => x.id === id)
      if (!d) throw new SimError('not_found', 'Deployment not found')
      if (d.status !== 'serving' && d.status !== 'degraded') throw new SimError('conflict', `${d.model} is ${d.status}`)
      return { baseUrl: route === 'gateway' ? 'http://gateway/v1' : `http://${d.replicas[0]?.nodeIds[0]}:${d.port}/v1`, model: d.model, label: d.displayName || d.model, nodeIds: d.replicas[0]?.nodeIds ?? [] }
    }, fakeChat)
  }

  list(): ShowcaseSession[] {
    return this.manager.list().map((s) => structuredClone(s))
  }

  start(input: ShowcaseInput): ShowcaseSession {
    try {
      return this.manager.start(input)
    } catch (e) {
      throw e instanceof SimError ? e : new SimError('conflict', e instanceof Error ? e.message : String(e))
    }
  }

  cancel(id: string): ShowcaseSession {
    return this.manager.cancel(id)
  }

  stream(id: string, h: ShowcaseStreamHandlers): () => void {
    let stopped = false
    void (async () => {
      for await (const e of this.manager.follow(id, { aborted: () => stopped })) {
        if (stopped) return
        if (e.type === 'state') h.onState(e.session)
        else if (e.type === 'delta') h.onDelta(e.delta)
        else if (e.type === 'end') h.onEnd(e.session)
      }
    })()
    return () => {
      stopped = true
    }
  }
}
