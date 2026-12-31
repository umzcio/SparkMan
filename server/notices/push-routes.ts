import type { Hono, MiddlewareHandler } from 'hono'
import { idOn } from '../../src/host-sessions/on-host.ts'
import { aboutSession, type PhoneSignUp } from '../../src/notices/protocol.ts'
import { pushError, type Push } from './push.ts'

/** How a phone asks to be called, and to be left alone. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountPush(app: Hono<any>, push: Push): void {
  app.get('/api/notices/push', (c) => c.json({ key: push.key, phones: push.list() }))
  app.post('/api/notices/push', async (c) => {
    const body: unknown = await c.req.json().catch(() => null)
    const wrong = pushError(body)
    if (wrong) return c.json({ error: wrong }, 400)
    const { name, again, ...to } = body as PhoneSignUp
    // not ok: it was removed in Settings, and should stop saying that it is there
    return c.json({ ok: push.add(to, { name, again: again === true }) })
  })
  app.delete('/api/notices/push', async (c) => {
    const { endpoint, id } = ((await c.req.json().catch(() => null)) ?? {}) as { endpoint?: unknown; id?: unknown }
    if (typeof endpoint === 'string') push.remove(endpoint)
    else if (typeof id === 'string' && id.length <= 64) push.forget(id)
    else return c.json({ error: 'endpoint or id is missing' }, 400)
    return c.json({ ok: true })
  })
}

/** A page answers what it was told: somebody is looking at that. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountSeen(app: Hono<any>, push: Push | undefined): void {
  app.post('/api/notices/seen', async (c) => {
    const { about } = ((await c.req.json().catch(() => null)) ?? {}) as { about?: unknown }
    if (typeof about !== 'string') return c.json({ error: 'about is missing' }, 400)
    push?.seen(about)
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
