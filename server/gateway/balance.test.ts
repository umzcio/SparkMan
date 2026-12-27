// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { Balance, conversationOf } from './balance.ts'
import { createGatewayApp } from './proxy.ts'
import { GatewayDb, type RouteTarget } from './store.ts'

const target = (id: string): RouteTarget => ({ deploymentId: id, engine: 'TensorFold', baseUrl: `http://${id}/v1`, nodeIds: [id], upstreamModel: 'up' })
const [a, b, c] = [target('a'), target('b'), target('c')]
const tensorfold = (running: number, waiting = 0, lanes = 8) => `tensorfold:requests_running ${running}\ntensorfold:requests_waiting ${waiting}\ntensorfold:lanes ${lanes}\n`
const vllm = (running: number, waiting = 0) => `vllm:num_requests_running{engine="0"} ${running}\nvllm:num_requests_waiting{engine="0"} ${waiting}\n`

/** servers that say this about themselves; without an entry one says nothing */
function setup(says: Record<string, string>) {
  let t = 1_000_000
  const asked: string[] = []
  const balance = new Balance({
    now: () => t,
    engineAuth: (id) => ({ authorization: `Bearer ${id}` }),
    fetch: (async (url: string, init: RequestInit) => {
      const id = new URL(url).host
      asked.push(`${url} ${(init.headers as Record<string, string>).authorization}`)
      return says[id] ? new Response(says[id]) : new Response('no', { status: 404 })
    }) as typeof fetch,
  })
  const order = async (targets: RouteTarget[], talk: Parameters<Balance['order']>[1] = null) => {
    await balance.look(targets)
    return balance.order(targets, talk).map((x) => x.deploymentId).join('')
  }
  return { balance, order, asked, says, later: (ms = 2000) => (t += ms) }
}

describe('which copy a request goes to', () => {
  it('is the freest one, whoever keeps the others busy', async () => {
    const { order, asked } = setup({ a: tensorfold(8, 1), b: tensorfold(5), c: tensorfold(1) })
    expect(await order([a, b, c])).toBe('cba')
    expect(asked[0]).toBe('http://a/metrics Bearer a')
  })

  it('is one with a free place, although it has more requests than a small one that is full', async () => {
    expect(await setup({ a: tensorfold(2, 0, 2), b: tensorfold(5) }).order([a, b])).toBe('ba')
    // vLLM doesn't say how many places it has: one that lets requests wait is full
    expect(await setup({ a: vllm(3, 2), b: vllm(9) }).order([a, b])).toBe('ba')
  })

  it('is asked once for a burst, which is spread over the copies', async () => {
    const { balance, order, asked, later, says } = setup({ a: tensorfold(1), b: tensorfold(0) })
    const went: string[] = []
    await Promise.all(Array.from({ length: 5 }, async () => {
      await balance.look([a, b])
      const [first] = balance.order([a, b], null)
      balance.open(first, null)
      went.push(first.deploymentId)
    }))
    expect(went.sort().join('')).toBe('aabbb')
    expect(asked).toHaveLength(2)
    // asked again, they count those themselves
    later()
    Object.assign(says, { a: tensorfold(3), b: tensorfold(4) })
    expect(await order([a, b])).toBe('ab')
  })

  it('goes by the gateway’s own requests when no server says anything, and prefers one that does to one that doesn’t', async () => {
    const { balance, order } = setup({})
    const over = balance.open(a, null)
    expect(await order([a, b])).toBe('ba')
    over()
    over()
    expect(await order([a, b])).toBe('ab')
    expect(await setup({ b: tensorfold(3) }).order([a, b])).toBe('ba')
    expect(await setup({ b: tensorfold(8) }).order([a, b])).toBe('ab')
  })

  it('goes on without a server that takes too long to answer', async () => {
    const balance = new Balance({ askMs: 20, fetch: ((url: string, init: RequestInit) => url.includes('//b/') ? Promise.resolve(new Response(tensorfold(4))) : new Promise((_, no) => init.signal!.addEventListener('abort', () => no(new Error('timeout'))))) as typeof fetch })
    await balance.look([a, b])
    expect(balance.order([a, b], null).map((x) => x.deploymentId)).toEqual(['b', 'a'])
  })

  it('asks nobody when there is only one copy', async () => {
    const { order, asked } = setup({ a: tensorfold(0) })
    expect(await order([a])).toBe('a')
    expect(asked).toEqual([])
  })

  it('stays the same for a conversation, until it would have to wait there', async () => {
    const { balance, order, says, later } = setup({ a: tensorfold(2), b: tensorfold(1) })
    const talk = { id: 'x', goesOn: true }
    balance.open(b, { ...talk, goesOn: false })()
    Object.assign(says, { a: tensorfold(0), b: tensorfold(7) })
    later()
    expect(await order([a, b], talk)).toBe('ba')
    // a new one that begins the same way isn't bound to it
    expect(await order([a, b], { ...talk, goesOn: false })).toBe('ab')
    says.b = tensorfold(8)
    later()
    expect(await order([a, b], talk)).toBe('ab')
    // full everywhere: it waits where it has been read
    says.a = tensorfold(8)
    later()
    expect(await order([a, b], talk)).toBe('ba')
  })
})

describe('which conversation a request belongs to', () => {
  const user = (content: unknown) => ({ role: 'user', content })
  const answer = { role: 'assistant', content: 'Hi' }

  it('is told by its beginning', () => {
    const system = { role: 'system', content: 'Be brief' }
    const first = conversationOf('k', 'm', { messages: [system, user('Hello')] })!
    expect(first.goesOn).toBe(false)
    expect(conversationOf('k', 'm', { messages: [system, user('Hello'), answer, user('More')] })).toEqual({ id: first.id, goesOn: true })
    for (const other of [conversationOf('k2', 'm', { messages: [system, user('Hello')] }), conversationOf('k', 'm2', { messages: [system, user('Hello')] }), conversationOf('k', 'm', { messages: [system, user('Hey')] })]) expect(other!.id).not.toBe(first.id)
  })

  it('is told for Anthropic’s and the Responses API too, whatever is marked for the cache', () => {
    const marked = conversationOf('k', 'm', { system: 'S', messages: [user([{ type: 'text', text: 'Hello', cache_control: { type: 'ephemeral' } }])] })!
    expect(conversationOf('k', 'm', { system: 'S', messages: [user([{ type: 'text', text: 'Hello' }]), answer, user('More')] })).toEqual({ id: marked.id, goesOn: true })
    expect(conversationOf('k', 'm', { instructions: 'S', input: [user('Hello'), answer, user('More')] })?.goesOn).toBe(true)
    expect(conversationOf('k', 'm', { input: 'Hello' })).toBeNull()
    expect(conversationOf('k', 'm', { prompt: 'Hello' })).toBeNull()
  })
})

it('a request goes past a copy that is full of others’ requests, and the conversation stays where it went', async () => {
  const db = new GatewayDb(':memory:')
  db.setRoutes({ updatedAt: Date.now(), models: { inkling: [a, b] } })
  const { secret } = db.createKey('laptop', 60)
  const says: Record<string, string> = { a: tensorfold(8), b: tensorfold(1) }
  const went: string[] = []
  let t = Date.now()
  const app = createGatewayApp(db, {
    now: () => (t += 1500),
    fetch: (async (url: string) => {
      const { host, pathname } = new URL(url)
      if (pathname === '/metrics') return new Response(says[host])
      went.push(host)
      return Response.json({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } })
    }) as typeof fetch,
  })
  const say = (...messages: unknown[]) => app.request('/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify({ model: 'inkling', messages }) })
  expect((await say({ role: 'user', content: 'Hello' })).status).toBe(200)
  says.a = tensorfold(0)
  await say({ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hi' }, { role: 'user', content: 'More' })
  await say({ role: 'user', content: 'Something else' })
  expect(went).toEqual(['b', 'b', 'a'])
})
