import type { Hono, MiddlewareHandler } from 'hono'
import { idOn } from '../../src/host-sessions/on-host.ts'
import { aboutSession, type PushTo } from '../../src/notices/protocol.ts'
import { pushError, type Push } from './push.ts'

/** How a phone asks to be called, and to be left alone. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountPush(app: Hono<any>, push: Push): void {
  app.get('/api/notices/push', (c) => c.json({ key: push.key }))
  app.post('/api/notices/push', async (c) => {
    const body: unknown = await c.req.json().catch(() => null)
    const wrong = pushError(body)
    if (wrong) return c.json({ error: wrong }, 400)
    push.add(body as PushTo)
    return c.json({ ok: true })
  })
  app.delete('/api/notices/push', async (c) => {
    const { endpoint } = (await c.req.json().catch(() => ({}))) as { endpoint?: unknown }
    if (typeof endpoint !== 'string') return c.json({ error: 'endpoint is missing' }, 400)
    push.remove(endpoint)
    return c.json({ ok: true })
  })
}

const MARKS = /^\/api\/(?:hosts\/([\w-]+)\/)?[\w-]+\/marks\/([\w-]{1,80})$/

/** A page says when somebody has read a conversation, on this machine or another one: then no phone has to ring for it. */
export function noteSeen(push: Push): MiddlewareHandler {
  return async (c, next) => {
    const [, host, id] = (c.req.method === 'POST' && MARKS.exec(c.req.path)) || []
    if (id) {
      const body = (await c.req.raw.clone().json().catch(() => null)) as { seen?: unknown } | null
      if (body?.seen === true) push.seen(aboutSession(idOn(host, id)))
    }
    await next()
  }
}
